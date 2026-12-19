use std::fs;
use std::io::Write;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Deserialize;

use super::path_medium::{PathMediumPreferenceSetting, PathMediumSetting, PeerMediumPins};
use super::pn_hosting_policy::PnHostingPolicy;
use super::propagation_mode::PropagationMode;
use super::types::{
    ContactRow, InterfaceRow, LxmfReactionRequest, LxmfSendRequest, NomadNodeRow, PeerRow,
    PropagationRow, RrcHubRow, StackIdentity,
};
use super::via::resolve_outbound_sent_via;

const STATE_FILE: &str = "mesh_client_stack.json";

#[allow(clippy::struct_excessive_bools)] // persisted flags mirror independent user prefs
pub struct PersistedState {
    /// Transient announce updates, covered by any successful full-state save.
    #[cfg(feature = "rns-stack")]
    discovery_dirty: AtomicBool,
    /// The JSON was replaced, but its directory entry still needs synchronization.
    directory_sync_pending: AtomicBool,
    #[cfg(all(test, unix))]
    pub(super) fail_next_directory_sync: AtomicBool,
    pub identity: StackIdentity,
    pub interfaces: Vec<InterfaceRow>,
    pub contacts: Vec<ContactRow>,
    pub peers: Vec<PeerRow>,
    pub propagation: Vec<PropagationRow>,
    pub messages: Vec<serde_json::Value>,
    pub rns_ready: bool,
    pub lxmf_ready: bool,
    pub preferred_propagation_id: Option<String>,
    pub primary_local_serial_interface_id: Option<String>,
    pub propagation_sync: serde_json::Value,
    pub auto_sync_interval_sec: u32,
    /// Renderer propagation mode; `Off` disables the outbound Direct→PN cascade.
    pub propagation_mode: PropagationMode,
    /// Destination hashes (32 lowercase hex) Auto must never sync or deposit on.
    /// Manual Prefer/Sync and explicit Add remain available.
    pub propagation_auto_blacklist: Vec<String>,
    /// LXMF local PN hosting / peering policy (defaults match rsLXMF / lxmd).
    pub pn_hosting_policy: PnHostingPolicy,
    pub nomad_nodes: Vec<NomadNodeRow>,
    pub rrc_hubs: Vec<RrcHubRow>,
    /// User preference: start Nomad page hosting when the live stack is up.
    pub nomad_serving_enabled: bool,
    /// Display name announced for the local Nomad node (falls back to identity name).
    pub nomad_serving_display_name: Option<String>,
    /// Absolute path to an external Nomad content folder (site root or pages dir).
    pub nomad_serving_content_source: Option<String>,
    /// Opt-in: serve Unix `+x` pages via CGI (default off).
    pub nomad_serving_allow_executable_pages: bool,
    /// User preference: restart the inbound rncp listener when the live stack is up.
    pub rncp_listener_enabled: bool,
    /// Inbound rncp save directory; `None` falls back to `<storage>/rncp_inbox`.
    pub rncp_listener_save_dir: Option<String>,
    pub rncp_listener_allow_fetch: bool,
    pub rncp_listener_fetch_jail: Option<String>,
    pub rncp_listener_overwrite: bool,
    /// Identity hashes for `allow_all_listed` policy; empty means `ask` mode.
    pub rncp_listener_allowed: Vec<String>,
    pub rncp_listener_blocked: Vec<String>,
    /// Global transport bias for the active path slot (rsReticulum `PathMediumPreference`).
    pub path_medium_preference: PathMediumPreferenceSetting,
    /// Per-destination medium pins that override the global preference.
    pub peer_medium_pins: PeerMediumPins,
}

impl PersistedState {
    pub fn load(config_dir: &Path, storage_dir: &Path) -> Self {
        let _ = fs::create_dir_all(config_dir);
        let _ = fs::create_dir_all(storage_dir);
        let path = storage_dir.join(STATE_FILE);
        if path.exists()
            && let Ok(raw) = fs::read_to_string(&path)
            && let Ok(state) = serde_json::from_str::<PersistedState>(&raw)
        {
            return state;
        }
        Self::default_empty()
    }

    pub(crate) fn default_empty() -> Self {
        Self {
            #[cfg(feature = "rns-stack")]
            discovery_dirty: AtomicBool::new(false),
            directory_sync_pending: AtomicBool::new(false),
            #[cfg(all(test, unix))]
            fail_next_directory_sync: AtomicBool::new(false),
            identity: StackIdentity::default(),
            interfaces: Vec::new(),
            contacts: Vec::new(),
            peers: Vec::new(),
            propagation: Vec::new(),
            messages: Vec::new(),
            rns_ready: false,
            lxmf_ready: false,
            preferred_propagation_id: None,
            primary_local_serial_interface_id: None,
            propagation_sync: serde_json::Value::Null,
            auto_sync_interval_sec: 3600,
            propagation_mode: PropagationMode::default(),
            propagation_auto_blacklist: Vec::new(),
            pn_hosting_policy: PnHostingPolicy::default(),
            nomad_nodes: Vec::new(),
            rrc_hubs: Vec::new(),
            nomad_serving_enabled: false,
            nomad_serving_display_name: None,
            nomad_serving_content_source: None,
            nomad_serving_allow_executable_pages: false,
            rncp_listener_enabled: false,
            rncp_listener_save_dir: None,
            rncp_listener_allow_fetch: false,
            rncp_listener_fetch_jail: None,
            rncp_listener_overwrite: false,
            rncp_listener_allowed: Vec::new(),
            rncp_listener_blocked: Vec::new(),
            path_medium_preference: PathMediumPreferenceSetting::default(),
            peer_medium_pins: PeerMediumPins::default(),
        }
    }

    pub fn ensure_defaults(&mut self) {
        if self.propagation.is_empty() {
            self.propagation.push(PropagationRow {
                id: "local-prop".into(),
                name: "Local propagation node".to_string(),
                hops: Some(0),
                enabled: false,
                status: "unknown".into(),
                destination_hash: None,
                public_key: None,
                identity_hash: None,
            });
        }
        self.sync_local_propagation_hash();
    }

    pub fn sync_local_propagation_hash(&mut self) {
        if !self.identity.configured {
            return;
        }
        if let Some(node) = self.propagation.iter_mut().find(|p| p.id == "local-prop") {
            node.destination_hash = Some(self.identity.lxmf_hash.clone());
        }
    }

    pub fn add_propagation_node(
        &mut self,
        destination_hash: &str,
        name: Option<String>,
    ) -> Result<PropagationRow, String> {
        let hash = destination_hash.trim().to_lowercase();
        if hash.len() != 32 || !hash.chars().all(|c| c.is_ascii_hexdigit()) {
            return Err("destination_hash must be 32 hex characters".into());
        }
        if self.propagation.iter().any(|p| {
            p.destination_hash
                .as_ref()
                .map(|d| d.to_lowercase() == hash)
                .unwrap_or(false)
        }) {
            return Err("propagation node already exists".into());
        }
        let id = format!("pn-{}", &hash[..8]);
        let row = PropagationRow {
            id,
            name: name.unwrap_or_else(|| format!("Propagation node {}", &hash[..8])),
            hops: None,
            enabled: true,
            status: "known".into(),
            destination_hash: Some(hash),
            public_key: None,
            identity_hash: None,
        };
        self.propagation.push(row.clone());
        Ok(row)
    }

    pub fn remove_propagation_node(&mut self, id: &str) -> Result<(), String> {
        if id == "local-prop" {
            return Err("cannot remove local propagation node".into());
        }
        if !id
            .strip_prefix("pn-")
            .is_some_and(|rest| rest.len() == 8 && rest.chars().all(|c| c.is_ascii_hexdigit()))
        {
            return Err(format!("invalid propagation node id: {id}"));
        }
        let idx = self
            .propagation
            .iter()
            .position(|p| p.id == id)
            .ok_or_else(|| format!("propagation node not found: {id}"))?;
        self.propagation.remove(idx);
        if self.preferred_propagation_id.as_deref() == Some(id) {
            self.preferred_propagation_id = None;
        }
        let syncing = self
            .propagation_sync
            .get("active")
            .and_then(serde_json::Value::as_bool)
            .unwrap_or(false)
            && self
                .propagation_sync
                .get("propagation_id")
                .and_then(|v| v.as_str())
                == Some(id);
        if syncing {
            self.cancel_propagation_sync();
        }
        Ok(())
    }

    pub fn rename_propagation_node(&mut self, id: &str, name: &str) -> Result<(), String> {
        if id == "local-prop" {
            return Err("cannot rename local propagation node".into());
        }
        if !id
            .strip_prefix("pn-")
            .is_some_and(|rest| rest.len() == 8 && rest.chars().all(|c| c.is_ascii_hexdigit()))
        {
            return Err(format!("invalid propagation node id: {id}"));
        }
        let trimmed = name.trim();
        if trimmed.is_empty() {
            return Err("name must not be empty".into());
        }
        if trimmed.chars().any(char::is_control) {
            return Err("name must not contain control characters".into());
        }
        if trimmed.chars().count() > 128 {
            return Err("name too long (max 128)".into());
        }
        let node = self
            .propagation
            .iter_mut()
            .find(|p| p.id == id)
            .ok_or_else(|| format!("propagation node not found: {id}"))?;
        node.name = trimmed.to_string();
        Ok(())
    }

    pub fn save(&self, _config_dir: &Path, storage_dir: &Path) -> Result<(), String> {
        let path = storage_dir.join(STATE_FILE);
        let mut value = serde_json::to_value(self).map_err(|e| e.to_string())?;
        if let Some(identity) = value.get_mut("identity").and_then(|v| v.as_object_mut()) {
            identity.remove("mnemonic");
        }
        let raw = serde_json::to_string_pretty(&value).map_err(|e| e.to_string())?;
        // A bounded shutdown may terminate the sidecar during a large save. Keep
        // the previous JSON intact until its complete replacement is ready.
        // Use normal file attributes and std's rename: its Windows fallback can
        // replace a destination with open readers, unlike tempfile::persist.
        let mut file = tempfile::Builder::new()
            .make_in(storage_dir, |path| {
                let mut options = fs::OpenOptions::new();
                options.write(true).create_new(true);
                #[cfg(unix)]
                {
                    use std::os::unix::fs::OpenOptionsExt;
                    options.mode(0o600);
                }
                options.open(path)
            })
            .map_err(|e| e.to_string())?;
        file.write_all(raw.as_bytes()).map_err(|e| e.to_string())?;
        file.as_file().sync_all().map_err(|e| e.to_string())?;
        // Close the writer before rename, retaining automatic cleanup on failure.
        let temp_path = file.into_temp_path();
        fs::rename(&temp_path, path).map_err(|e| e.to_string())?;
        // Rename commits the mutation. Returning an error afterward would let
        // callers roll back memory even though disk already contains the change.
        #[cfg(feature = "rns-stack")]
        self.discovery_dirty.store(false, Ordering::Relaxed);
        self.directory_sync_pending.store(true, Ordering::Relaxed);
        if let Err(error) = self.sync_directory(storage_dir) {
            tracing::warn!(%error, "state file replaced but directory sync failed; durability retry pending");
        }
        Ok(())
    }

    pub(super) fn sync_directory(&self, storage_dir: &Path) -> Result<(), String> {
        #[cfg(all(test, unix))]
        if self.fail_next_directory_sync.swap(false, Ordering::Relaxed) {
            return Err("injected directory sync failure".into());
        }
        // Windows has no portable directory fsync through std; file contents are
        // synchronized there, but rename durability still depends on the OS.
        #[cfg(unix)]
        fs::File::open(storage_dir)
            .and_then(|directory| directory.sync_all())
            .map_err(|e| e.to_string())?;
        #[cfg(not(unix))]
        let _ = storage_dir;
        self.directory_sync_pending.store(false, Ordering::Relaxed);
        Ok(())
    }

    pub(super) fn directory_sync_pending(&self) -> bool {
        self.directory_sync_pending.load(Ordering::Relaxed)
    }

    #[cfg(feature = "rns-stack")]
    pub(super) fn persistence_pending(&self) -> bool {
        self.discovery_dirty() || self.directory_sync_pending()
    }

    #[cfg(feature = "rns-stack")]
    pub(super) fn discovery_dirty(&self) -> bool {
        self.discovery_dirty.load(Ordering::Relaxed)
    }

    /// JSON snapshots omit runtime bookkeeping. A failed user save must not erase
    /// pending discovery or durability retries when its changes are rolled back.
    pub(super) fn restore_after_failed_save(&mut self, restored: Self) {
        restored
            .directory_sync_pending
            .store(self.directory_sync_pending(), Ordering::Relaxed);
        #[cfg(feature = "rns-stack")]
        restored
            .discovery_dirty
            .store(self.discovery_dirty(), Ordering::Relaxed);
        *self = restored;
    }

    fn now_secs() -> u64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs()
    }

    pub fn set_propagation_enabled(&mut self, id: &str, enabled: bool) -> Result<(), String> {
        let node = self
            .propagation
            .iter_mut()
            .find(|p| p.id == id)
            .ok_or_else(|| format!("propagation node not found: {id}"))?;
        node.enabled = enabled;
        node.status = if enabled { "active" } else { "idle" }.into();
        Ok(())
    }

    pub fn set_preferred_propagation(&mut self, id: &str) -> Result<(), String> {
        if !self.propagation.iter().any(|p| p.id == id) {
            return Err(format!("propagation node not found: {id}"));
        }
        self.preferred_propagation_id = Some(id.to_string());
        Ok(())
    }

    // Used by StackHandle when `rns-stack` is off; tests cover the stub.
    #[cfg_attr(feature = "rns-stack", allow(dead_code))]
    pub fn start_propagation_sync(&mut self, propagation_id: &str) -> Result<(), String> {
        if !self.propagation.iter().any(|p| p.id == propagation_id) {
            return Err(format!("propagation node not found: {propagation_id}"));
        }
        self.propagation_sync = serde_json::json!({
            "active": true,
            "progress": 0,
            "message": null,
            "propagation_id": propagation_id,
        });
        Ok(())
    }

    pub fn cancel_propagation_sync(&mut self) {
        self.propagation_sync = serde_json::json!({
            "active": false,
            "progress": 0,
            "message": null,
        });
    }

    pub fn set_auto_sync_interval_sec(&mut self, sec: u32) {
        self.auto_sync_interval_sec = sec;
    }

    pub fn set_propagation_mode(&mut self, mode: PropagationMode) {
        self.propagation_mode = mode;
    }

    /// Cap so a misbehaving UI cannot grow the Auto ignore list without bound.
    const PROPAGATION_AUTO_BLACKLIST_CAP: usize = 256;

    /// Normalize and validate a PN destination hash for the Auto blacklist.
    /// Trim + lowercase only — reject unless the whole string is exactly 32 ASCII hex chars
    /// (do not strip arbitrary non-hex characters).
    pub fn normalize_propagation_auto_blacklist_hash(raw: &str) -> Result<String, String> {
        let clean = raw.trim().to_lowercase();
        if clean.len() != 32 || !clean.chars().all(|c| c.is_ascii_hexdigit()) {
            return Err("destination_hash must be 32 hex characters".into());
        }
        Ok(clean)
    }

    pub fn add_propagation_auto_blacklist(&mut self, destination_hash: &str) -> Result<(), String> {
        let hash = Self::normalize_propagation_auto_blacklist_hash(destination_hash)?;
        if self.propagation_auto_blacklist.iter().any(|h| h == &hash) {
            return Ok(());
        }
        if self.propagation_auto_blacklist.len() >= Self::PROPAGATION_AUTO_BLACKLIST_CAP {
            return Err("propagation Auto blacklist is full".into());
        }
        self.propagation_auto_blacklist.push(hash);
        Ok(())
    }

    pub fn remove_propagation_auto_blacklist(
        &mut self,
        destination_hash: &str,
    ) -> Result<(), String> {
        let hash = Self::normalize_propagation_auto_blacklist_hash(destination_hash)?;
        let before = self.propagation_auto_blacklist.len();
        self.propagation_auto_blacklist.retain(|h| h != &hash);
        if self.propagation_auto_blacklist.len() == before {
            return Err(format!("destination_hash not in Auto blacklist: {hash}"));
        }
        Ok(())
    }

    pub fn set_pn_hosting_policy(&mut self, policy: PnHostingPolicy) -> Result<(), String> {
        let policy = policy.sanitized()?;
        self.pn_hosting_policy = policy;
        Ok(())
    }

    pub fn set_path_medium_preference(&mut self, preference: PathMediumPreferenceSetting) {
        self.path_medium_preference = preference;
    }

    /// Set (`Some`) or clear (`None`) a destination's medium pin; returns the canonical hash.
    pub fn set_peer_medium_pin(
        &mut self,
        hash: &str,
        pin: Option<PathMediumSetting>,
    ) -> Result<String, String> {
        self.peer_medium_pins.set(hash, pin)
    }

    pub fn upsert_nomad_node(
        &mut self,
        hash: &str,
        identity_hash: Option<String>,
        display_name: Option<String>,
        hops: Option<u8>,
    ) {
        #[cfg(feature = "rns-stack")]
        self.discovery_dirty.store(true, Ordering::Relaxed);
        let key = hash.to_lowercase();
        let now = Self::now_secs();
        if let Some(node) = self
            .nomad_nodes
            .iter_mut()
            .find(|n| n.destination_hash.to_lowercase() == key)
        {
            if identity_hash.is_some() {
                node.identity_hash = identity_hash;
            }
            if display_name.is_some() {
                node.display_name = display_name;
            }
            if hops.is_some() {
                node.hops = hops;
            }
            node.last_seen = Some(now);
            node.status = Some("online".into());
            return;
        }
        self.nomad_nodes.push(NomadNodeRow {
            destination_hash: hash.to_string(),
            identity_hash,
            display_name,
            last_seen: Some(now),
            favorited: false,
            identify: false,
            hops,
            status: Some("online".into()),
        });
    }

    pub fn set_nomad_favorite(&mut self, hash: &str, favorited: bool) {
        let key = hash.to_lowercase();
        if let Some(node) = self
            .nomad_nodes
            .iter_mut()
            .find(|n| n.destination_hash.to_lowercase() == key)
        {
            node.favorited = favorited;
            return;
        }
        self.nomad_nodes.push(NomadNodeRow {
            destination_hash: hash.to_string(),
            identity_hash: None,
            display_name: None,
            last_seen: Some(Self::now_secs()),
            favorited,
            identify: false,
            hops: None,
            status: Some("unknown".into()),
        });
    }

    /// Persist the per-node "identify when connecting" choice. Turning it off
    /// for a node we have never seen is a no-op (no placeholder row).
    pub fn set_nomad_identify(&mut self, hash: &str, identify: bool) {
        let key = hash.trim().to_lowercase();
        if let Some(node) = self
            .nomad_nodes
            .iter_mut()
            .find(|n| n.destination_hash.to_lowercase() == key)
        {
            node.identify = identify;
            return;
        }
        if !identify {
            return;
        }
        self.nomad_nodes.push(NomadNodeRow {
            destination_hash: hash.trim().to_string(),
            identity_hash: None,
            display_name: None,
            last_seen: Some(Self::now_secs()),
            favorited: false,
            identify: true,
            hops: None,
            status: Some("unknown".into()),
        });
    }

    /// Turn identify off for every Nomad node; returns how many rows changed.
    pub fn clear_nomad_identify_all(&mut self) -> usize {
        let mut cleared = 0;
        for node in &mut self.nomad_nodes {
            if node.identify {
                node.identify = false;
                cleared += 1;
            }
        }
        cleared
    }

    pub fn upsert_rrc_hub(
        &mut self,
        hash: &str,
        identity_hash: Option<String>,
        display_name: Option<String>,
        hops: Option<u8>,
        source: &str,
    ) {
        self.upsert_rrc_hub_named(hash, identity_hash, display_name, hops, source, None);
    }

    /// `name_source`: recommended | welcome | manual | announce (defaults from `source`).
    pub fn upsert_rrc_hub_named(
        &mut self,
        hash: &str,
        identity_hash: Option<String>,
        display_name: Option<String>,
        hops: Option<u8>,
        source: &str,
        name_source: Option<&str>,
    ) {
        #[cfg(feature = "rns-stack")]
        self.discovery_dirty.store(true, Ordering::Relaxed);
        let key = hash.to_lowercase();
        let now = Self::now_secs();
        let recommended = super::rrc_defaults::RRC_DEFAULT_HUBS
            .iter()
            .any(|h| h.eq_ignore_ascii_case(&key));
        let incoming_name_source = name_source.unwrap_or(match source {
            "recommended" => "recommended",
            "manual" => "manual",
            "welcome" => "welcome",
            _ => "announce",
        });
        let name_pri = |s: &str| -> u8 {
            match s {
                "recommended" => 40,
                "welcome" => 30,
                "manual" => 20,
                _ => 10,
            }
        };
        if let Some(hub) = self
            .rrc_hubs
            .iter_mut()
            .find(|h| h.destination_hash.to_lowercase() == key)
        {
            if identity_hash.is_some() {
                hub.identity_hash = identity_hash;
            }
            if let Some(ref name) = display_name {
                let prev_src = hub.name_source.as_deref().unwrap_or(if hub.recommended {
                    "recommended"
                } else {
                    "announce"
                });
                let allow = name_pri(incoming_name_source) >= name_pri(prev_src)
                    || hub.display_name.is_none();
                // Never let announce clobber a curated recommended label.
                let block_announce_on_recommended =
                    hub.recommended && incoming_name_source == "announce";
                if allow && !block_announce_on_recommended {
                    hub.display_name = Some(name.clone());
                    hub.name_source = Some(incoming_name_source.into());
                }
            }
            if hops.is_some() {
                hub.hops = hops;
            }
            if source == "discovered" || (source == "manual" && hub.source != "recommended") {
                if hub.source == "recommended" && source == "discovered" {
                    hub.source = "discovered".into();
                } else if hub.source != "discovered" {
                    hub.source = source.into();
                }
            }
            hub.recommended = hub.recommended || recommended;
            hub.last_seen = Some(now);
            hub.status = Some("online".into());
            return;
        }
        self.rrc_hubs.push(RrcHubRow {
            destination_hash: hash.to_string(),
            identity_hash,
            display_name,
            name_source: Some(incoming_name_source.into()),
            last_seen: Some(now),
            favorited: false,
            hops,
            status: Some("online".into()),
            source: if recommended && source != "manual" {
                "recommended".into()
            } else {
                source.into()
            },
            recommended,
            announce_stamped: None,
        });
    }

    /// Record whether the latest hub announce carried a RNS 1.6 stamp extension.
    pub fn set_rrc_hub_announce_stamped(&mut self, hash: &str, stamped: bool) {
        #[cfg(feature = "rns-stack")]
        self.discovery_dirty.store(true, Ordering::Relaxed);
        let key = hash.to_lowercase();
        if let Some(hub) = self
            .rrc_hubs
            .iter_mut()
            .find(|h| h.destination_hash.to_lowercase() == key)
        {
            hub.announce_stamped = Some(stamped);
        }
    }

    pub fn set_rrc_favorite(&mut self, hash: &str, favorited: bool) {
        let key = hash.to_lowercase();
        if let Some(hub) = self
            .rrc_hubs
            .iter_mut()
            .find(|h| h.destination_hash.to_lowercase() == key)
        {
            hub.favorited = favorited;
            return;
        }
        let recommended = super::rrc_defaults::RRC_DEFAULT_HUBS
            .iter()
            .any(|h| h.eq_ignore_ascii_case(&key));
        self.rrc_hubs.push(RrcHubRow {
            destination_hash: hash.to_string(),
            identity_hash: None,
            display_name: None,
            name_source: None,
            last_seen: Some(Self::now_secs()),
            favorited,
            hops: None,
            status: Some("unknown".into()),
            source: "manual".into(),
            recommended,
            announce_stamped: None,
        });
    }

    pub fn clear_peers(&mut self) {
        self.peers.clear();
    }

    pub fn clear_contacts(&mut self) {
        self.contacts.clear();
    }

    /// Move LXMF contacts into the peer cache (keep display names on Peers after contact wipe).
    pub fn demote_contacts_to_peers(&mut self) {
        for contact in self.contacts.clone() {
            let hash = contact.destination_hash;
            if let Some(peer) = self
                .peers
                .iter_mut()
                .find(|p| p.destination_hash.eq_ignore_ascii_case(&hash))
            {
                if peer.display_name.as_ref().is_none_or(String::is_empty)
                    && let Some(name) = contact.display_name.filter(|n| !n.is_empty())
                {
                    peer.display_name = Some(name);
                }
                if peer.last_seen.is_none() {
                    peer.last_seen = contact.last_heard;
                }
                continue;
            }
            self.peers.push(PeerRow {
                destination_hash: hash,
                display_name: contact.display_name,
                hops: None,
                last_seen: contact.last_heard,
                interface: None,
                path_hash: None,
                via_hash: None,
                public_key: None,
            });
        }
    }

    /// Explicit contact upsert (not called from LXMF send/receive). Kept for unit tests and
    /// any future manual sidecar write path; messaging must not auto-promote contacts.
    #[allow(dead_code)] // intentional: production messaging paths no longer call this
    pub fn upsert_contact(&mut self, hash: &str, name: Option<String>) {
        let hash = super::topology::canonicalize_destination_hash(hash)
            .unwrap_or_else(|| hash.trim().to_ascii_lowercase());
        // Reject hash-prefix placeholders so LXMF sender aliases cannot wipe announce names.
        let name = name.and_then(|n| {
            let trimmed = n.trim().to_string();
            if trimmed.is_empty() || super::topology::is_hash_prefix_alias(&hash, &trimmed) {
                None
            } else {
                Some(trimmed)
            }
        });
        if let Some(c) = self
            .contacts
            .iter_mut()
            .find(|c| c.destination_hash.eq_ignore_ascii_case(&hash))
        {
            if c.destination_hash != hash {
                c.destination_hash = hash.clone();
            }
            if let Some(new_name) = name {
                c.display_name = Some(new_name);
            }
            // nameless upserts leave an existing real/empty name alone.
            c.last_heard = Some(Self::now_secs());
            return;
        }
        self.contacts.push(ContactRow {
            destination_hash: hash,
            display_name: name,
            last_heard: Some(Self::now_secs()),
            favorited: false,
        });
    }

    /// Upsert a contact, filling a missing name from announce/peer cache when needed.
    #[allow(dead_code)] // intentional: production messaging paths no longer call this
    pub fn upsert_contact_with_name_cache(
        &mut self,
        hash: &str,
        name: Option<&str>,
        name_cache: &std::collections::HashMap<String, String>,
    ) {
        let hash = super::topology::canonicalize_destination_hash(hash)
            .unwrap_or_else(|| hash.trim().to_ascii_lowercase());
        let stored = self
            .contacts
            .iter()
            .find(|c| c.destination_hash.eq_ignore_ascii_case(&hash))
            .and_then(|c| c.display_name.clone());
        let cache = name_cache
            .get(&hash)
            .or_else(|| {
                name_cache
                    .iter()
                    .find(|(k, _)| k.eq_ignore_ascii_case(&hash))
                    .map(|(_, v)| v)
            })
            .map(String::as_str);
        let resolved = super::topology::resolve_contact_name_for_upsert(
            &hash,
            name.or(stored.as_deref()),
            cache,
        );
        self.upsert_contact(&hash, resolved);
    }

    /// Offline/stub LXMF send used when the `rns-stack` feature is off.
    #[cfg_attr(feature = "rns-stack", allow(dead_code))]
    pub fn send_lxmf_local(&mut self, req: &LxmfSendRequest) -> Result<serde_json::Value, String> {
        if !self.identity.configured {
            return Err("identity not configured".into());
        }
        if !req.attachments.is_empty() || req.image.is_some() {
            return Err("lxmf attachments require live rns-stack sidecar".into());
        }
        let ts = Self::now_secs();
        // Contacts are manual-only; offline/mock send must not auto-add the recipient.
        let sent_via = resolve_outbound_sent_via(&self.interfaces);
        let mut payload = serde_json::json!({
            "sender_hash": self.identity.lxmf_hash,
            "sender_name": self.identity.display_name.clone().unwrap_or_else(|| "Self".into()),
            "text": req.text,
            "timestamp": ts * 1000,
            "to_hash": req.destination_hash,
            "reply_to_hash": req.reply_to_hash,
            "reply_to_id": req.reply_to_id,
            "reply_preview_text": req.reply_preview_text,
            "direction": "outbound",
            "sent_via": sent_via,
            "received_via": sent_via
        });
        let hash_input = format!(
            "{}:{}:{}",
            payload["sender_hash"].as_str().unwrap_or_default(),
            payload["timestamp"].as_i64().unwrap_or(0),
            payload["text"].as_str().unwrap_or_default()
        );
        if let Some(obj) = payload.as_object_mut() {
            obj.insert(
                "message_hash".into(),
                serde_json::Value::String(format!("{:032x}", stable_hash(&hash_input))),
            );
        }
        self.messages.push(payload.clone());
        Ok(payload)
    }

    #[allow(clippy::unnecessary_wraps)] // Result matches other LXMF send helpers for uniform ? handling
    #[cfg_attr(feature = "rns-stack", allow(dead_code))]
    pub fn send_reaction(
        &mut self,
        req: &LxmfReactionRequest,
    ) -> Result<serde_json::Value, String> {
        let ts = Self::now_secs();
        Ok(serde_json::json!({
            "sender_hash": self.identity.lxmf_hash,
            "sender_name": self.identity.display_name.clone().unwrap_or_else(|| "Self".into()),
            "text": req.emoji,
            "timestamp": ts * 1000,
            "to_hash": req.destination_hash,
            "reaction_target": req.target_hash,
            "direction": "outbound"
        }))
    }

    #[allow(clippy::unnecessary_wraps)] // Result matches factory_reset callers that use ?
    pub fn factory_reset_state(&mut self) -> Result<(), String> {
        let interfaces = self.interfaces.clone();
        *self = Self::default_empty();
        self.interfaces = interfaces;
        self.ensure_defaults();
        Ok(())
    }

    #[allow(clippy::unnecessary_wraps)] // Result matches delete_message_by_hash callers that use ?
    pub fn delete_message_by_hash(&mut self, message_hash: &str) -> Result<bool, String> {
        let before = self.messages.len();
        self.messages
            .retain(|m| m.get("message_hash").and_then(|v| v.as_str()) != Some(message_hash));
        Ok(self.messages.len() < before)
    }
}

#[cfg_attr(feature = "rns-stack", allow(dead_code))]
pub(crate) fn stable_hash(s: &str) -> u128 {
    let mut h: u128 = 0xcbf2_9ce4_8422_2325;
    for b in s.bytes() {
        h ^= b as u128;
        h = h.wrapping_mul(0x0100_0000_01b3);
    }
    h
}

impl serde::Serialize for PersistedState {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        use serde::ser::SerializeStruct;
        let mut s = serializer.serialize_struct("PersistedState", 30)?;
        s.serialize_field("identity", &self.identity)?;
        s.serialize_field("interfaces", &self.interfaces)?;
        s.serialize_field("contacts", &self.contacts)?;
        s.serialize_field("peers", &self.peers)?;
        s.serialize_field("propagation", &self.propagation)?;
        s.serialize_field("messages", &self.messages)?;
        s.serialize_field("rns_ready", &self.rns_ready)?;
        s.serialize_field("lxmf_ready", &self.lxmf_ready)?;
        s.serialize_field("preferred_propagation_id", &self.preferred_propagation_id)?;
        s.serialize_field(
            "primary_local_serial_interface_id",
            &self.primary_local_serial_interface_id,
        )?;
        s.serialize_field("propagation_sync", &self.propagation_sync)?;
        s.serialize_field("auto_sync_interval_sec", &self.auto_sync_interval_sec)?;
        s.serialize_field("propagation_mode", &self.propagation_mode)?;
        s.serialize_field(
            "propagation_auto_blacklist",
            &self.propagation_auto_blacklist,
        )?;
        s.serialize_field("pn_hosting_policy", &self.pn_hosting_policy)?;
        s.serialize_field("nomad_nodes", &self.nomad_nodes)?;
        s.serialize_field("rrc_hubs", &self.rrc_hubs)?;
        s.serialize_field("nomad_serving_enabled", &self.nomad_serving_enabled)?;
        s.serialize_field(
            "nomad_serving_display_name",
            &self.nomad_serving_display_name,
        )?;
        s.serialize_field(
            "nomad_serving_content_source",
            &self.nomad_serving_content_source,
        )?;
        s.serialize_field(
            "nomad_serving_allow_executable_pages",
            &self.nomad_serving_allow_executable_pages,
        )?;
        s.serialize_field("rncp_listener_enabled", &self.rncp_listener_enabled)?;
        s.serialize_field("rncp_listener_save_dir", &self.rncp_listener_save_dir)?;
        s.serialize_field("rncp_listener_allow_fetch", &self.rncp_listener_allow_fetch)?;
        s.serialize_field("rncp_listener_fetch_jail", &self.rncp_listener_fetch_jail)?;
        s.serialize_field("rncp_listener_overwrite", &self.rncp_listener_overwrite)?;
        s.serialize_field("rncp_listener_allowed", &self.rncp_listener_allowed)?;
        s.serialize_field("rncp_listener_blocked", &self.rncp_listener_blocked)?;
        s.serialize_field("path_medium_preference", &self.path_medium_preference)?;
        s.serialize_field("peer_medium_pins", &self.peer_medium_pins)?;
        s.end()
    }
}

impl<'de> serde::Deserialize<'de> for PersistedState {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        #[derive(Deserialize)]
        #[allow(clippy::struct_excessive_bools)] // mirrors PersistedState field-for-field
        struct Raw {
            identity: StackIdentity,
            interfaces: Vec<InterfaceRow>,
            contacts: Vec<ContactRow>,
            peers: Vec<PeerRow>,
            propagation: Vec<PropagationRow>,
            messages: Vec<serde_json::Value>,
            rns_ready: bool,
            lxmf_ready: bool,
            #[serde(default)]
            preferred_propagation_id: Option<String>,
            #[serde(default)]
            primary_local_serial_interface_id: Option<String>,
            #[serde(default)]
            propagation_sync: serde_json::Value,
            #[serde(default)]
            auto_sync_interval_sec: u32,
            #[serde(default)]
            propagation_mode: PropagationMode,
            #[serde(default)]
            propagation_auto_blacklist: Vec<String>,
            #[serde(default)]
            pn_hosting_policy: PnHostingPolicy,
            #[serde(default)]
            nomad_nodes: Vec<NomadNodeRow>,
            #[serde(default)]
            rrc_hubs: Vec<RrcHubRow>,
            #[serde(default)]
            nomad_serving_enabled: bool,
            #[serde(default)]
            nomad_serving_display_name: Option<String>,
            #[serde(default)]
            nomad_serving_content_source: Option<String>,
            #[serde(default)]
            nomad_serving_allow_executable_pages: bool,
            #[serde(default)]
            rncp_listener_enabled: bool,
            #[serde(default)]
            rncp_listener_save_dir: Option<String>,
            #[serde(default)]
            rncp_listener_allow_fetch: bool,
            #[serde(default)]
            rncp_listener_fetch_jail: Option<String>,
            #[serde(default)]
            rncp_listener_overwrite: bool,
            #[serde(default)]
            rncp_listener_allowed: Vec<String>,
            #[serde(default)]
            rncp_listener_blocked: Vec<String>,
            #[serde(default)]
            path_medium_preference: PathMediumPreferenceSetting,
            #[serde(default)]
            peer_medium_pins: PeerMediumPins,
        }
        let raw = Raw::deserialize(deserializer)?;
        Ok(Self {
            #[cfg(feature = "rns-stack")]
            discovery_dirty: AtomicBool::new(false),
            directory_sync_pending: AtomicBool::new(false),
            #[cfg(all(test, unix))]
            fail_next_directory_sync: AtomicBool::new(false),
            identity: raw.identity,
            interfaces: raw.interfaces,
            contacts: raw.contacts,
            peers: raw.peers,
            propagation: raw.propagation,
            messages: raw.messages,
            rns_ready: raw.rns_ready,
            lxmf_ready: raw.lxmf_ready,
            preferred_propagation_id: raw.preferred_propagation_id,
            primary_local_serial_interface_id: raw.primary_local_serial_interface_id,
            propagation_sync: if raw.propagation_sync.is_null() {
                serde_json::Value::Null
            } else {
                raw.propagation_sync
            },
            auto_sync_interval_sec: raw.auto_sync_interval_sec,
            propagation_mode: raw.propagation_mode,
            propagation_auto_blacklist: {
                let mut cleaned = Vec::new();
                for raw_hash in raw.propagation_auto_blacklist {
                    if let Ok(hash) = Self::normalize_propagation_auto_blacklist_hash(&raw_hash)
                        && !cleaned.iter().any(|h| h == &hash)
                    {
                        cleaned.push(hash);
                    }
                    if cleaned.len() >= Self::PROPAGATION_AUTO_BLACKLIST_CAP {
                        break;
                    }
                }
                cleaned
            },
            pn_hosting_policy: raw.pn_hosting_policy,
            nomad_nodes: raw.nomad_nodes,
            rrc_hubs: raw.rrc_hubs,
            nomad_serving_enabled: raw.nomad_serving_enabled,
            nomad_serving_display_name: raw.nomad_serving_display_name,
            nomad_serving_content_source: raw.nomad_serving_content_source,
            nomad_serving_allow_executable_pages: super::restored_nomad_allow_executable_pages(
                raw.nomad_serving_allow_executable_pages,
            ),
            rncp_listener_enabled: raw.rncp_listener_enabled,
            rncp_listener_save_dir: raw.rncp_listener_save_dir,
            rncp_listener_allow_fetch: raw.rncp_listener_allow_fetch,
            rncp_listener_fetch_jail: raw.rncp_listener_fetch_jail,
            rncp_listener_overwrite: raw.rncp_listener_overwrite,
            rncp_listener_allowed: raw.rncp_listener_allowed,
            rncp_listener_blocked: raw.rncp_listener_blocked,
            path_medium_preference: raw.path_medium_preference,
            peer_medium_pins: raw.peer_medium_pins,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::io::Read;

    #[test]
    fn save_atomically_replaces_state_without_persisting_mnemonic() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(STATE_FILE);
        let mut state = PersistedState::default_empty();
        state.identity.mnemonic = Some("test-only secret".into());
        state.save(dir.path(), dir.path()).unwrap();
        let original = fs::read_to_string(&path).unwrap();
        let mut previous_reader = fs::File::open(&path).unwrap();
        state.upsert_nomad_node(
            "00112233445566778899aabbccddeeff",
            None,
            Some("new".into()),
            Some(1),
        );
        state.save(dir.path(), dir.path()).unwrap();

        let mut old_contents = String::new();
        previous_reader.read_to_string(&mut old_contents).unwrap();
        assert_eq!(
            old_contents, original,
            "an existing reader must see the intact previous file"
        );
        let updated = fs::read_to_string(&path).unwrap();
        assert!(!updated.contains("test-only secret"));
        assert!(!updated.contains("discovery_dirty"));
        assert!(!updated.contains("directory_sync_pending"));
        assert_eq!(
            serde_json::from_str::<PersistedState>(&updated)
                .unwrap()
                .nomad_nodes
                .len(),
            1
        );
        assert_eq!(
            fs::read_dir(dir.path()).unwrap().count(),
            1,
            "successful saves leave no temp files"
        );
    }

    fn peer(hash: &str, name: &str) -> PeerRow {
        PeerRow {
            destination_hash: hash.into(),
            display_name: Some(name.into()),
            hops: Some(1),
            last_seen: Some(1),
            interface: None,
            path_hash: None,
            via_hash: None,
            public_key: None,
        }
    }

    #[test]
    fn upsert_contact_with_name_cache_fills_from_peer_announce() {
        let hash = "aabbccddeeff00112233445566778899";
        let mut state = PersistedState::default_empty();
        state.peers.push(peer(hash, "Hub Peer"));
        let cache = super::super::topology::build_topology_name_map(
            &state.peers,
            &state.contacts,
            &state.nomad_nodes,
        );
        state.upsert_contact_with_name_cache(hash, None, &cache);
        assert_eq!(state.contacts.len(), 1);
        assert_eq!(state.contacts[0].destination_hash, hash);
        assert_eq!(state.contacts[0].display_name.as_deref(), Some("Hub Peer"));
    }

    #[test]
    fn upsert_contact_keeps_real_name_over_hash_prefix() {
        let hash = "deadbeefcafebabe0123456789abcdef";
        let mut state = PersistedState::default_empty();
        state.upsert_contact(hash, Some("Alice".into()));
        state.upsert_contact(hash, Some("deadbeefcafe".into()));
        assert_eq!(state.contacts.len(), 1);
        assert_eq!(state.contacts[0].display_name.as_deref(), Some("Alice"));
    }

    #[test]
    fn upsert_contact_with_name_cache_replaces_hash_prefix_placeholder() {
        let hash = "aabbccddeeff00112233445566778899";
        let mut state = PersistedState::default_empty();
        state.upsert_contact(hash, Some("aabbccddeeff".into()));
        assert!(state.contacts[0].display_name.is_none());
        state.upsert_contact(hash, Some("aabbccddeeff".into()));
        let mut cache = HashMap::new();
        cache.insert(hash.into(), "Cached Alias".into());
        state.upsert_contact_with_name_cache(hash, Some("aabbccddeeff"), &cache);
        assert_eq!(
            state.contacts[0].display_name.as_deref(),
            Some("Cached Alias")
        );
    }

    #[test]
    fn upsert_contact_canonicalizes_uppercase_hash() {
        let upper = "AABBCCDDEEFF00112233445566778899";
        let lower = "aabbccddeeff00112233445566778899";
        let mut state = PersistedState::default_empty();
        state.upsert_contact(upper, Some("Named".into()));
        state.upsert_contact(lower, None);
        assert_eq!(state.contacts.len(), 1);
        assert_eq!(state.contacts[0].destination_hash, lower);
        assert_eq!(state.contacts[0].display_name.as_deref(), Some("Named"));
    }

    #[test]
    fn send_lxmf_local_does_not_auto_add_contact() {
        let dest = "aabbccddeeff00112233445566778899";
        let mut state = PersistedState::default_empty();
        state.identity = StackIdentity {
            configured: true,
            identity_hash: "11".repeat(16),
            lxmf_hash: "22".repeat(16),
            display_name: Some("Self".into()),
            mnemonic: None,
        };
        state.peers.push(peer(dest, "Hub Peer"));
        let payload = state
            .send_lxmf_local(&LxmfSendRequest {
                destination_hash: dest.into(),
                text: "hi".into(),
                reply_to_hash: None,
                reply_to_id: None,
                reply_preview_text: None,
                audio: None,
                attachments: Vec::new(),
                image: None,
            })
            .expect("send");
        assert_eq!(payload["to_hash"], dest);
        assert_eq!(payload["direction"], "outbound");
        assert!(
            state.contacts.is_empty(),
            "offline send must not promote recipient to contacts"
        );
    }

    #[test]
    fn add_propagation_node_preserves_optional_identity_fields_on_mutate() {
        let mut state = PersistedState::default_empty();
        state.ensure_defaults();
        let mut row = state
            .add_propagation_node("aabbccddeeff00112233445566778899", Some("Remote".into()))
            .expect("add");
        row.public_key = Some("ab".repeat(64));
        row.identity_hash = Some("cd".repeat(16));
        if let Some(node) = state.propagation.iter_mut().find(|p| p.id == row.id) {
            node.public_key = row.public_key.clone();
            node.identity_hash = row.identity_hash.clone();
        }
        let json = serde_json::to_value(&state).expect("serialize");
        let restored: PersistedState = serde_json::from_value(json).expect("deserialize");
        let node = restored
            .propagation
            .iter()
            .find(|p| p.id == row.id)
            .expect("row");
        assert_eq!(
            node.public_key.as_deref(),
            Some(row.public_key.as_deref().unwrap())
        );
        assert_eq!(
            node.identity_hash.as_deref(),
            Some(row.identity_hash.as_deref().unwrap())
        );
    }

    #[test]
    fn remove_propagation_node_rejects_local_prop() {
        let mut state = PersistedState::default_empty();
        state.ensure_defaults();
        assert!(state.remove_propagation_node("local-prop").is_err());
        assert!(state.propagation.iter().any(|p| p.id == "local-prop"));
    }

    #[test]
    fn remove_propagation_node_clears_preferred_and_sync() {
        let mut state = PersistedState::default_empty();
        let row = state
            .add_propagation_node("aabbccddeeff00112233445566778899", Some("Remote".into()))
            .expect("add");
        state.preferred_propagation_id = Some(row.id.clone());
        state.start_propagation_sync(&row.id).expect("start sync");
        state.remove_propagation_node(&row.id).expect("remove");
        assert!(!state.propagation.iter().any(|p| p.id == row.id));
        assert!(state.preferred_propagation_id.is_none());
        assert_eq!(
            state
                .propagation_sync
                .get("active")
                .and_then(serde_json::Value::as_bool),
            Some(false)
        );
    }

    #[test]
    fn propagation_auto_blacklist_add_remove_normalizes_hash() {
        let mut state = PersistedState::default_empty();
        let hash = "DEADBEEFcafeBABE0123456789ABCDEF";
        state
            .add_propagation_auto_blacklist(hash)
            .expect("add blacklist");
        assert_eq!(
            state.propagation_auto_blacklist,
            vec!["deadbeefcafebabe0123456789abcdef".to_string()]
        );
        // Trim + case fold only — do not strip embedded non-hex.
        state
            .add_propagation_auto_blacklist(&format!("  {hash}  "))
            .expect("trim whitespace");
        assert_eq!(state.propagation_auto_blacklist.len(), 1);
        assert!(
            state
                .add_propagation_auto_blacklist(&format!("{hash}!"))
                .is_err(),
            "must reject hashes with non-hex junk instead of stripping"
        );
        // Idempotent re-add.
        state.add_propagation_auto_blacklist(hash).expect("re-add");
        assert_eq!(state.propagation_auto_blacklist.len(), 1);
        assert!(state.add_propagation_auto_blacklist("not-a-hash").is_err());
        state
            .remove_propagation_auto_blacklist(hash)
            .expect("remove");
        assert!(
            state.propagation_auto_blacklist.is_empty(),
            "{:?}",
            state.propagation_auto_blacklist
        );
        assert!(state.remove_propagation_auto_blacklist(hash).is_err());
    }

    #[test]
    fn propagation_auto_blacklist_rejects_add_when_at_cap() {
        let mut state = PersistedState::default_empty();
        for i in 0..PersistedState::PROPAGATION_AUTO_BLACKLIST_CAP {
            let hash = format!("{i:032x}");
            state
                .add_propagation_auto_blacklist(&hash)
                .unwrap_or_else(|e| panic!("add {i}: {e}"));
        }
        assert_eq!(
            state.propagation_auto_blacklist.len(),
            PersistedState::PROPAGATION_AUTO_BLACKLIST_CAP
        );
        let overflow = format!("{:032x}", PersistedState::PROPAGATION_AUTO_BLACKLIST_CAP);
        assert_eq!(
            state.add_propagation_auto_blacklist(&overflow).unwrap_err(),
            "propagation Auto blacklist is full"
        );
    }

    #[test]
    fn rename_propagation_node_updates_name() {
        let mut state = PersistedState::default_empty();
        let row = state
            .add_propagation_node("deadbeefcafebabe0123456789abcdef", None)
            .expect("add");
        state
            .rename_propagation_node(&row.id, "  Hub PN  ")
            .expect("rename");
        assert_eq!(
            state
                .propagation
                .iter()
                .find(|p| p.id == row.id)
                .map(|p| p.name.as_str()),
            Some("Hub PN")
        );
        assert!(state.rename_propagation_node("local-prop", "Nope").is_err());
        assert!(state.rename_propagation_node(&row.id, "   ").is_err());
        assert!(state.rename_propagation_node("not-a-pn", "Nope").is_err());
        assert!(
            state
                .rename_propagation_node(&row.id, "bad\u{0001}name")
                .is_err()
        );
        assert!(
            state
                .rename_propagation_node(&row.id, &"x".repeat(129))
                .is_err()
        );
    }

    #[test]
    fn remove_propagation_node_rejects_invalid_id() {
        let mut state = PersistedState::default_empty();
        assert!(state.remove_propagation_node("pn-short").is_err());
        assert!(state.remove_propagation_node("evil-id").is_err());
    }

    #[test]
    fn nomad_serving_fields_round_trip_and_default_when_absent() {
        let mut state = PersistedState::default_empty();
        state.nomad_serving_enabled = true;
        state.nomad_serving_display_name = Some("Home".into());
        state.nomad_serving_content_source = Some("/tmp/nomad-page".into());
        state.nomad_serving_allow_executable_pages = true;
        let json = serde_json::to_string(&state).expect("serialize");
        let loaded: PersistedState = serde_json::from_str(&json).expect("deserialize");
        assert!(loaded.nomad_serving_enabled);
        assert_eq!(loaded.nomad_serving_display_name.as_deref(), Some("Home"));
        assert_eq!(
            loaded.nomad_serving_content_source.as_deref(),
            Some("/tmp/nomad-page")
        );
        // Windows restore forces the CGI flag off even if the saved document says true.
        #[cfg(windows)]
        assert!(!loaded.nomad_serving_allow_executable_pages);
        #[cfg(not(windows))]
        assert!(loaded.nomad_serving_allow_executable_pages);

        // Strip the new keys from a valid serialized document (older clients).
        let mut value: serde_json::Value = serde_json::from_str(&json).expect("value");
        let obj = value.as_object_mut().expect("object");
        obj.remove("nomad_serving_enabled");
        obj.remove("nomad_serving_display_name");
        obj.remove("nomad_serving_content_source");
        obj.remove("nomad_serving_allow_executable_pages");
        let legacy_state: PersistedState =
            serde_json::from_value(value).expect("legacy without serving keys");
        assert!(!legacy_state.nomad_serving_enabled);
        assert!(legacy_state.nomad_serving_display_name.is_none());
        assert!(legacy_state.nomad_serving_content_source.is_none());
        assert!(!legacy_state.nomad_serving_allow_executable_pages);
    }

    #[test]
    fn pn_hosting_policy_round_trip_and_default_when_absent() {
        let mut state = PersistedState::default_empty();
        let policy = PnHostingPolicy {
            peering_cost: 20,
            max_peering_cost: 26,
            node_name: Some("Test PN".into()),
            static_peers: vec!["aabbccddeeff00112233445566778899".into()],
            ..PnHostingPolicy::default()
        };
        state
            .set_pn_hosting_policy(policy.clone())
            .expect("set valid policy");
        let json = serde_json::to_string(&state).expect("serialize");
        let loaded: PersistedState = serde_json::from_str(&json).expect("deserialize");
        assert_eq!(loaded.pn_hosting_policy.peering_cost, 20);
        assert_eq!(
            loaded.pn_hosting_policy.node_name.as_deref(),
            Some("Test PN")
        );
        assert_eq!(
            loaded.pn_hosting_policy.static_peers,
            vec!["aabbccddeeff00112233445566778899"]
        );

        let mut value: serde_json::Value = serde_json::from_str(&json).expect("value");
        let obj = value.as_object_mut().expect("object");
        obj.remove("pn_hosting_policy");
        let legacy_state: PersistedState =
            serde_json::from_value(value).expect("legacy without pn_hosting_policy");
        assert_eq!(legacy_state.pn_hosting_policy, PnHostingPolicy::default());
    }

    #[test]
    fn set_pn_hosting_policy_rejects_invalid() {
        let mut state = PersistedState::default_empty();
        let before = state.pn_hosting_policy.clone();
        let bad = PnHostingPolicy {
            peering_cost: 30,
            max_peering_cost: 26,
            ..PnHostingPolicy::default()
        };
        assert_eq!(
            state.set_pn_hosting_policy(bad).unwrap_err(),
            "peering_cost_exceeds_max"
        );
        assert_eq!(state.pn_hosting_policy, before);
    }

    #[test]
    fn path_medium_defaults_to_lowest_with_no_pins() {
        let state = PersistedState::default_empty();
        assert_eq!(
            state.path_medium_preference,
            PathMediumPreferenceSetting::Lowest
        );
        assert!(state.peer_medium_pins.is_empty());
    }

    #[test]
    fn path_medium_fields_round_trip_and_default_when_absent() {
        let hash = "aabbccddeeff00112233445566778899";
        let mut state = PersistedState::default_empty();
        state.set_path_medium_preference(PathMediumPreferenceSetting::Rf);
        state
            .set_peer_medium_pin(hash, Some(PathMediumSetting::Network))
            .expect("pin");
        let json = serde_json::to_string(&state).expect("serialize");
        let loaded: PersistedState = serde_json::from_str(&json).expect("deserialize");
        assert_eq!(
            loaded.path_medium_preference,
            PathMediumPreferenceSetting::Rf
        );
        assert_eq!(
            loaded.peer_medium_pins.get(hash),
            Some(PathMediumSetting::Network)
        );

        // Strip the new keys from a valid serialized document (older clients).
        let mut value: serde_json::Value = serde_json::from_str(&json).expect("value");
        let obj = value.as_object_mut().expect("object");
        obj.remove("path_medium_preference");
        obj.remove("peer_medium_pins");
        let legacy_state: PersistedState =
            serde_json::from_value(value).expect("legacy without path medium keys");
        assert_eq!(
            legacy_state.path_medium_preference,
            PathMediumPreferenceSetting::Lowest
        );
        assert!(legacy_state.peer_medium_pins.is_empty());
    }

    #[test]
    fn set_peer_medium_pin_updates_and_clears() {
        let hash = "deadbeefcafebabe0123456789abcdef";
        let mut state = PersistedState::default_empty();
        let canonical = state
            .set_peer_medium_pin(&hash.to_ascii_uppercase(), Some(PathMediumSetting::Rf))
            .expect("pin");
        assert_eq!(canonical, hash);
        assert_eq!(
            state.peer_medium_pins.get(hash),
            Some(PathMediumSetting::Rf)
        );
        state
            .set_peer_medium_pin(hash, None)
            .expect("clear existing pin");
        assert!(state.peer_medium_pins.get(hash).is_none());
        assert!(
            state
                .set_peer_medium_pin("nothex", Some(PathMediumSetting::Rf))
                .is_err()
        );
    }

    #[test]
    fn corrupt_path_medium_values_do_not_reset_state_file() {
        let mut state = PersistedState::default_empty();
        state.set_path_medium_preference(PathMediumPreferenceSetting::Network);
        let json = serde_json::to_string(&state).expect("serialize");
        let mut value: serde_json::Value = serde_json::from_str(&json).expect("value");
        let obj = value.as_object_mut().expect("object");
        obj.insert("path_medium_preference".into(), serde_json::json!("bogus"));
        obj.insert(
            "peer_medium_pins".into(),
            serde_json::json!({ "nothex": "rf" }),
        );
        let loaded: PersistedState = serde_json::from_value(value).expect("tolerant load");
        assert_eq!(
            loaded.path_medium_preference,
            PathMediumPreferenceSetting::Lowest
        );
        assert!(loaded.peer_medium_pins.is_empty());
    }

    #[test]
    fn rncp_listener_fields_round_trip_and_default_when_absent() {
        let mut state = PersistedState::default_empty();
        state.rncp_listener_enabled = true;
        state.rncp_listener_save_dir = Some("/tmp/rncp-inbox".into());
        state.rncp_listener_allow_fetch = true;
        state.rncp_listener_fetch_jail = Some("/tmp/rncp-jail".into());
        state.rncp_listener_overwrite = true;
        state.rncp_listener_allowed = vec!["aa".repeat(16)];
        state.rncp_listener_blocked = vec!["bb".repeat(16)];
        let json = serde_json::to_string(&state).expect("serialize");
        let loaded: PersistedState = serde_json::from_str(&json).expect("deserialize");
        assert!(loaded.rncp_listener_enabled);
        assert_eq!(
            loaded.rncp_listener_save_dir.as_deref(),
            Some("/tmp/rncp-inbox")
        );
        assert!(loaded.rncp_listener_allow_fetch);
        assert_eq!(
            loaded.rncp_listener_fetch_jail.as_deref(),
            Some("/tmp/rncp-jail")
        );
        assert!(loaded.rncp_listener_overwrite);
        assert_eq!(loaded.rncp_listener_allowed, vec!["aa".repeat(16)]);
        assert_eq!(loaded.rncp_listener_blocked, vec!["bb".repeat(16)]);

        // Strip the new keys from a valid serialized document (older clients).
        let mut value: serde_json::Value = serde_json::from_str(&json).expect("value");
        let obj = value.as_object_mut().expect("object");
        for key in [
            "rncp_listener_enabled",
            "rncp_listener_save_dir",
            "rncp_listener_allow_fetch",
            "rncp_listener_fetch_jail",
            "rncp_listener_overwrite",
            "rncp_listener_allowed",
            "rncp_listener_blocked",
        ] {
            obj.remove(key);
        }
        let legacy_state: PersistedState =
            serde_json::from_value(value).expect("legacy without rncp listener keys");
        assert!(!legacy_state.rncp_listener_enabled);
        assert!(legacy_state.rncp_listener_save_dir.is_none());
        assert!(
            legacy_state.rncp_listener_allowed.is_empty(),
            "{:?}",
            legacy_state.rncp_listener_allowed
        );
    }
}
