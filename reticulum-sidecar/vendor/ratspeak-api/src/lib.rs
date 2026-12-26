//! The typed contract between the Ratspeak Core host and its clients.
//!
//! Each command is a type carrying its registry name, its arguments encoded
//! exactly as the host decodes them (Tauri's camelCase keys), and its reply.
//! The host binds every implementation with `#[command(contract = ...)]`, so
//! a mismatch in name, arguments or reply fails to compile. Each event in
//! [`events`] names its payload, and the host can emit only those.

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

pub mod activity;
pub mod app_lock;
pub mod attention;
pub mod bridge;
pub mod browser;
pub mod channel_hub;
pub mod channels;
pub mod contacts;
pub mod events;
pub mod games;
pub mod identity;
pub mod interfaces;
pub mod messaging;
pub mod network;
pub mod rsnode;
pub mod settings;
pub mod system;
pub mod voice;
#[cfg(feature = "schema")]
pub mod wire;

/// This contract's version. Within 1.x every change is additive: a host
/// accepts apps built against its own minor and the one before it (N-1), so
/// the two apps can update in either order. A breaking change bumps `major`;
/// the wire-contract check fails one that leaves it alone.
pub const API_VERSION: ApiVersion = ApiVersion { major: 1, minor: 1 };

/// An API version, `major.minor`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ApiVersion {
    pub major: u16,
    pub minor: u16,
}

impl std::fmt::Display for ApiVersion {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "{}.{}", self.major, self.minor)
    }
}

/// The API versions an app works with, both ends included.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ApiRange {
    pub min: ApiVersion,
    pub max: ApiVersion,
}

impl ApiRange {
    /// An app built against this contract: exactly its version.
    pub const CURRENT: Self = Self {
        min: API_VERSION,
        max: API_VERSION,
    };

    pub fn contains(&self, version: ApiVersion) -> bool {
        self.min <= version && version <= self.max
    }

    /// Whether a host speaking `host` serves this app: within its range, or
    /// (from 1.0) one minor newer than its newest, by the N-1 promise.
    pub fn served_by(&self, host: ApiVersion) -> bool {
        self.contains(host)
            || (host.major >= 1
                && host.major == self.max.major
                && host.minor == self.max.minor.saturating_add(1))
    }
}

impl std::fmt::Display for ApiRange {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        if self.min == self.max {
            write!(formatter, "{}", self.min)
        } else {
            write!(formatter, "{} to {}", self.min, self.max)
        }
    }
}

/// `{"ok": true}`: the command took effect.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct Ack {
    pub ok: bool,
}

/// Commands whose reply can carry a [`Secret`]. The host answers them only for
/// Ratspeak Core and the CLI.
pub const SECRET_REPLIES: &[&str] = &[
    "activity_reveal",
    "api_create_identity",
    "api_export_identity_reticulum_base32",
    "api_export_identity_reticulum_base64",
    "api_import_identity_base64",
    "api_interface_private_options",
    "api_setup_complete",
    "bridge_page_login",
    "export_shared_access",
    "export_network_identity",
    "hw_import_existing",
    "hw_provision_hardware_only",
    "hw_provision_recoverable",
    "hw_restore",
    "import_shared_access",
    "open_bridge_pairing",
    "restore_seed_identity",
    "reveal_identity_mnemonic",
];

/// Everything Ratspeak, the messenger, may call; the host refuses it every
/// other command. Network controls are the switches, Pause all, Bluetooth
/// Peer's time, Local Network with its defaults, and announcing: adding,
/// editing, hosting, keys and identities stay with Ratspeak Core.
pub const MESSENGER_COMMANDS: &[&str] = &[
    "accept_public_channel_consent",
    "add_app_lock_key",
    "add_contact",
    "add_paper_message",
    "api_adoption_notice_seen",
    "api_app_lock",
    "api_app_settings",
    "api_ble_peer_available",
    "api_ble_peer_status",
    "api_blocked_contacts",
    "api_call_history",
    "api_channel_history",
    "api_channel_hub",
    "api_channel_participants",
    "api_channel_room_index",
    "api_channel_unread",
    "api_channels",
    "api_clear_contacts",
    "api_clear_messages",
    "api_contact_card",
    "api_contacts",
    "api_conversation",
    "api_diagnostic_log",
    "api_file_metadata",
    "api_file_read_chunk",
    "api_files",
    "api_get_peers_snapshot",
    "api_hub_interfaces",
    "api_identity",
    "api_list_identities",
    "api_lxmf_conversations",
    "api_lxmf_limits",
    "api_message_delivery",
    "api_muted_conversations",
    "api_network_ownership",
    "api_network_settings",
    "api_network_status",
    "api_notification_settings",
    "api_preview_contact_card",
    "api_propagation",
    "api_propagation_nodes",
    "api_reset_database",
    "api_saved_channel_hubs",
    "api_saved_channel_rooms",
    "api_search_messages",
    "api_set_display_name",
    "api_set_foreground",
    "api_setup_create",
    "api_setup_restart",
    "api_setup_status",
    "api_startup_progress",
    "api_trusted_link_hosts",
    "api_version",
    "app_in_use",
    "app_lock_challenge",
    "append_attachment_stage",
    "audio_attach",
    "audio_detach",
    "audio_interrupted",
    "audio_played",
    "audio_stats",
    "begin_attachment_stage",
    "block_contact",
    "call_log_mark_seen",
    "cancel_attachment_stage",
    "cancel_lxmf_message",
    "check_contact_status",
    "clear_trusted_link_hosts",
    "connect_channel_hub",
    "create_conversation_thread",
    "create_paper_message",
    "delete_conversation",
    "delete_game_session",
    "delete_messages",
    "disable_auto_interface",
    "disable_ble_peer_interface",
    "disconnect_channel_hub",
    "discover_channel_hubs",
    "enable_auto_interface",
    "enable_ble_peer_interface",
    "get_all_game_sessions",
    "get_available_games",
    "get_conversation",
    "get_conversation_threads",
    "get_network_migration_status",
    "get_paper_uri",
    "get_path_index",
    "hide_conversation",
    "host_clients",
    "host_info",
    "import_contact_card",
    "inspect_image_attachment_stage",
    "join_channel",
    "join_official_server",
    "lock_app",
    "mark_channel_room_read",
    "mark_game_read",
    "mark_image_attachment_stage_as_file",
    "mark_read",
    "part_channel",
    "pause_all_interfaces",
    "pause_interface",
    "prepare_image_attachment_stage",
    "preview_paper_message",
    "recover_app_lock",
    "refresh_channel_directory",
    "refresh_propagation_nodes",
    "register_client_alerts",
    "remove_contact",
    "remove_saved_channel_hub",
    "remove_saved_channel_room",
    "rename_conversation_thread",
    "request_app_route",
    "resend_last_game_action",
    "resolve_lxmf_address",
    "resume_all_interfaces",
    "resume_interface",
    "retry_deferred_propagation",
    "retry_lxmf_message",
    "rsnode_update_cancel",
    "rsnode_update_start",
    "rsnode_update_state",
    "save_channel_hub",
    "save_channel_room",
    "send_channel_message",
    "send_game_action",
    "send_lxmf_message",
    "send_lxmf_propagated",
    "send_lxmf_reply",
    "send_lxmf_voice_message",
    "send_lxmf_with_attachment",
    "send_lxmf_with_staged_attachment",
    "send_reaction",
    "set_announce_ratspeak_usage",
    "set_app_lock_biometrics",
    "set_appearance",
    "set_auto_announce",
    "set_ble_peer_duration",
    "set_channel_room_notification_level",
    "set_conversation_background",
    "set_conversation_muted",
    "set_desktop_notifications",
    "set_haptics_enabled",
    "set_hide_callers",
    "set_hide_known_spam_peers",
    "set_identity_status",
    "set_lxmf_keep_trying",
    "set_lxmf_limit_1mb",
    "set_notification_preview",
    "set_paper_messages_enabled",
    "set_peers_sort",
    "set_profile",
    "set_propagation_mode",
    "set_propagation_node",
    "set_stamp_settings",
    "set_text_scale",
    "set_ui_state",
    "set_window_decorations_setting",
    "sync_propagation",
    "trigger_announce",
    "trust_link_host",
    "try_waiting_now",
    "unblock_contact",
    "unlock_app",
    "unlock_identity",
    "unregister_client_alerts",
    "untrust_link_host",
    "voice_answer",
    "voice_call",
    "voice_hangup",
    "voice_memo_cancel",
    "voice_memo_decode_data",
    "voice_memo_decode_stored",
    "voice_memo_inspect_stored",
    "voice_memo_pause",
    "voice_memo_playback_session_stop",
    "voice_memo_playback_start",
    "voice_memo_start",
    "voice_memo_status",
    "voice_memo_stop",
    "voice_microphone_access",
    "voice_reject",
    "voice_restart_speaker",
    "voice_set_external_busy",
    "voice_set_microphone_muted",
    "voice_set_talk",
    "voice_status",
];

/// A passcode, PIN, recovery phrase or key. Sent as a plain string; `Debug`
/// never shows it and dropping it zeroizes it.
#[derive(Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(transparent)]
pub struct Secret(String);

impl Secret {
    pub fn new(secret: impl Into<String>) -> Self {
        Self(secret.into())
    }

    pub fn expose(&self) -> &str {
        &self.0
    }

    /// The caller takes over zeroizing it.
    pub fn into_inner(mut self) -> String {
        std::mem::take(&mut self.0)
    }
}

impl Drop for Secret {
    fn drop(&mut self) {
        zeroize::Zeroize::zeroize(&mut self.0);
    }
}

impl std::fmt::Debug for Secret {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("Secret(..)")
    }
}

/// `{"message": "..."}`: what the host started doing.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct Notice {
    pub message: String,
}

/// For `skip_serializing_if`: a flag the wire carries only when set.
pub(crate) fn is_false(value: &bool) -> bool {
    !*value
}

/// For `serde(default)`: a flag a host from before it had always set.
pub(crate) fn yes() -> bool {
    true
}

/// SQLite-style flags: `bool` here, `0`/`1` on the wire.
pub(crate) mod flag {
    use serde::{Deserialize, Deserializer, Serializer};

    pub fn serialize<S: Serializer>(value: &bool, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_i64(i64::from(*value))
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(deserializer: D) -> Result<bool, D::Error> {
        i64::deserialize(deserializer).map(|value| value != 0)
    }
}

/// Every contract type; with the `schema` feature, each has a JSON Schema.
#[cfg(feature = "schema")]
pub trait Schema: schemars::JsonSchema {}
#[cfg(feature = "schema")]
impl<T: schemars::JsonSchema + ?Sized> Schema for T {}
#[cfg(not(feature = "schema"))]
pub trait Schema {}
#[cfg(not(feature = "schema"))]
impl<T: ?Sized> Schema for T {}

/// A host command answered with JSON.
pub trait Command: Serialize + Schema {
    /// The name the host registers it under.
    const NAME: &'static str;
    type Reply: DeserializeOwned + Schema;
}

/// An event the host emits.
pub trait Event {
    /// The name clients receive it under.
    const NAME: &'static str;
    type Payload: Serialize + DeserializeOwned + Schema;
}

/// A host command answered with raw bytes.
pub trait BinaryCommand: Serialize + Schema {
    /// The name the host registers it under.
    const NAME: &'static str;
}

/// Sees every command in the contract; see [`visit_commands`].
pub trait CommandVisitor {
    fn command<C: Command>(&mut self);
    fn binary<C: BinaryCommand>(&mut self);
}

/// Calls `visitor` once for every command.
pub fn visit_commands(visitor: &mut impl CommandVisitor) {
    activity::visit_commands(visitor);
    app_lock::visit_commands(visitor);
    bridge::visit_commands(visitor);
    browser::visit_commands(visitor);
    channel_hub::visit_commands(visitor);
    channels::visit_commands(visitor);
    contacts::visit_commands(visitor);
    games::visit_commands(visitor);
    identity::visit_commands(visitor);
    interfaces::visit_commands(visitor);
    messaging::visit_commands(visitor);
    network::visit_commands(visitor);
    rsnode::visit_commands(visitor);
    settings::visit_commands(visitor);
    system::visit_commands(visitor);
    voice::visit_commands(visitor);
}

/// `a == b` in const context, for the host's compile-time bindings.
#[doc(hidden)]
pub const fn same_name(a: &str, b: &str) -> bool {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    if a.len() != b.len() {
        return false;
    }
    let mut index = 0;
    while index < a.len() {
        if a[index] != b[index] {
            return false;
        }
        index += 1;
    }
    true
}

/// Declares a module's commands as `Name = "registry_name" { argument: Type }
/// -> Reply;`, and its `visit_commands`. A `-> bytes` reply declares a
/// [`BinaryCommand`].
#[macro_export]
macro_rules! commands {
    (@munch [$($json:ident)*] [$($binary:ident)*]) => {
        /// Calls `visitor` once for every command this module declares.
        pub(crate) fn visit_commands(visitor: &mut impl $crate::CommandVisitor) {
            $(visitor.command::<$json>();)*
            $(visitor.binary::<$binary>();)*
        }
    };
    (@munch [$($json:ident)*] [$($binary:ident)*]
        $(#[$meta:meta])*
        $name:ident = $wire:literal { $($(#[$field_meta:meta])* $field:ident : $ty:ty),* $(,)? } -> bytes;
        $($rest:tt)*
    ) => {
        $crate::commands!(@struct $(#[$meta])* $name { $($(#[$field_meta])* $field : $ty),* });
        impl $crate::BinaryCommand for $name {
            const NAME: &'static str = $wire;
        }
        $crate::commands!(@munch [$($json)*] [$($binary)* $name] $($rest)*);
    };
    (@munch [$($json:ident)*] [$($binary:ident)*]
        $(#[$meta:meta])*
        $name:ident = $wire:literal { $($(#[$field_meta:meta])* $field:ident : $ty:ty),* $(,)? } -> $reply:ty;
        $($rest:tt)*
    ) => {
        $crate::commands!(@struct $(#[$meta])* $name { $($(#[$field_meta])* $field : $ty),* });
        impl $crate::Command for $name {
            const NAME: &'static str = $wire;
            type Reply = $reply;
        }
        $crate::commands!(@munch [$($json)* $name] [$($binary)*] $($rest)*);
    };
    (@struct $(#[$meta:meta])* $name:ident { $($(#[$field_meta:meta])* $field:ident : $ty:ty),* }) => {
        $(#[$meta])*
        #[derive(Debug, Clone, PartialEq, ::serde::Serialize, ::serde::Deserialize)]
        #[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
        #[serde(rename_all = "camelCase")]
        pub struct $name {
            $($(#[$field_meta])* pub $field: $ty),*
        }
    };
    ($($commands:tt)*) => {
        $crate::commands!(@munch [] [] $($commands)*);
    };
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::{BTreeMap, BTreeSet};

    const SOURCES: [&str; 18] = [
        include_str!("activity.rs"),
        include_str!("app_lock.rs"),
        include_str!("attention.rs"),
        include_str!("bridge.rs"),
        include_str!("channel_hub.rs"),
        include_str!("channels.rs"),
        include_str!("contacts.rs"),
        include_str!("events.rs"),
        include_str!("games.rs"),
        include_str!("identity.rs"),
        include_str!("interfaces.rs"),
        include_str!("lib.rs"),
        include_str!("messaging.rs"),
        include_str!("network.rs"),
        include_str!("rsnode.rs"),
        include_str!("settings.rs"),
        include_str!("system.rs"),
        include_str!("voice.rs"),
    ];

    fn identifiers(text: &str) -> impl Iterator<Item = &str> {
        text.split(|c: char| !c.is_alphanumeric() && c != '_')
            .filter(|word| word.starts_with(char::is_uppercase))
    }

    fn carries_secret<'a>(
        text: &'a str,
        bodies: &BTreeMap<&'a str, &'a str>,
        seen: &mut BTreeSet<&'a str>,
    ) -> bool {
        identifiers(text).any(|name| {
            name == "Secret"
                || (seen.insert(name)
                    && bodies
                        .get(name)
                        .is_some_and(|body| carries_secret(body, bodies, seen)))
        })
    }

    /// The commands whose reply type, followed through its fields, holds a `Secret`.
    fn secret_replies_in_source() -> BTreeSet<String> {
        let mut bodies = BTreeMap::new();
        for source in SOURCES {
            for keyword in ["pub struct ", "pub enum "] {
                for (start, _) in source.match_indices(keyword) {
                    let rest = &source[start + keyword.len()..];
                    let name = rest
                        .split(|c: char| !c.is_alphanumeric() && c != '_')
                        .next()
                        .unwrap();
                    let body = match (rest.find('{'), rest.find(';')) {
                        (Some(open), semi) if semi.is_none_or(|semi| open < semi) => {
                            &rest[open..open + rest[open..].find("\n}").unwrap_or(0)]
                        }
                        _ => &rest[..rest.find(';').unwrap_or(0)],
                    };
                    bodies.insert(name, body);
                }
            }
        }
        let mut found = BTreeSet::new();
        for source in SOURCES {
            for block in source.split("crate::commands! {").skip(1) {
                let block = &block[..block.find("\n}\n").unwrap_or(block.len())];
                for (start, _) in block.match_indices(" = \"") {
                    let rest = &block[start + 4..];
                    let name = &rest[..rest.find('"').unwrap()];
                    let arrow = rest.find("-> ").unwrap() + 3;
                    let reply = &rest[arrow..arrow + rest[arrow..].find(';').unwrap()];
                    if carries_secret(reply, &bodies, &mut BTreeSet::new()) {
                        found.insert(name.to_string());
                    }
                }
            }
        }
        found
    }

    #[test]
    fn every_reply_that_carries_a_secret_is_listed() {
        let listed: BTreeSet<String> = SECRET_REPLIES.iter().map(|name| name.to_string()).collect();
        assert_eq!(secret_replies_in_source(), listed);
    }

    #[test]
    fn the_messengers_commands_exist_and_carry_no_secret() {
        let mut names: BTreeSet<&str> = ["host_info", "host_clients", "api_set_foreground"].into();
        for source in SOURCES {
            for block in source.split("crate::commands! {").skip(1) {
                let block = &block[..block.find("\n}\n").unwrap_or(block.len())];
                for (start, _) in block.match_indices(" = \"") {
                    let rest = &block[start + 4..];
                    names.insert(&rest[..rest.find('"').unwrap()]);
                }
            }
        }
        for window in MESSENGER_COMMANDS.windows(2) {
            assert!(window[0] < window[1], "{} is out of order", window[1]);
        }
        for name in MESSENGER_COMMANDS {
            assert!(names.contains(name), "{name} is not a command");
            assert!(
                !SECRET_REPLIES.contains(name),
                "{name} replies with a secret"
            );
        }
    }

    #[test]
    fn secrets_travel_as_strings_and_never_print() {
        let secret = Secret::new("1234");
        assert_eq!(serde_json::to_value(&secret).unwrap(), "1234");
        assert_eq!(format!("{secret:?}"), "Secret(..)");
        assert_eq!(
            serde_json::from_value::<Secret>("1234".into()).unwrap(),
            secret
        );
    }

    #[test]
    fn names_compare_by_content() {
        assert!(same_name("mark_read", "mark_read"));
        assert!(!same_name("mark_read", "mark_reads"));
        assert!(!same_name("mark_read", "mark_rean"));
    }
}
