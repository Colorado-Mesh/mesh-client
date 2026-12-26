//! Hosting an RRC hub for others. Hosting is desktop-only; elsewhere the
//! overview reports `supported: false`.

use serde::{Deserialize, Serialize};

use crate::Secret;

crate::commands! {
    GetChannelHub = "api_channel_hub" {} -> ChannelHubOverview;
    /// The Settings switch; off also stops the hub.
    SetChannelHostingEnabled = "set_channel_hosting_enabled" { enabled: bool } -> ChannelHubOverview;
    StartChannelHub = "channel_hub_start" {} -> ChannelHubOverview;
    StopChannelHub = "channel_hub_stop" {} -> ChannelHubOverview;
    SetChannelHubConfig = "channel_hub_set_config" { args: ChannelHubConfigArgs } -> ChannelHubOverview;
    GetChannelHubAdmin = "api_channel_hub_admin" {} -> ChannelHubAdminSnapshot;
    MutateChannelHub = "channel_hub_admin_mutate" {
        args: ChannelHubAdminMutationArgs,
    } -> ChannelHubAdminSnapshot;
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChannelHubConfigArgs {
    #[serde(default)]
    pub hub_name: Option<String>,
    #[serde(default)]
    pub greeting: Option<String>,
    #[serde(default)]
    pub announce_interval_secs: Option<u64>,
    /// Memory-only operator context. 0 disables it; otherwise whole hours
    /// between one and 24 are accepted.
    #[serde(default)]
    pub recent_activity_retention_secs: Option<u64>,
}

/// A room's complete policy. Every flag is required, so an omitted checkbox
/// cannot silently keep stale authority.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct ChannelHubAdminRoomPolicyArgs {
    pub invite_only: bool,
    pub moderated: bool,
    pub no_outside_messages: bool,
    pub private: bool,
    pub topic_operators_only: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum ChannelHubAdminRoomRoleArgs {
    Operator,
    Voice,
}

/// An owner's change, tagged by `action`. Target identities are full hashes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub enum ChannelHubAdminMutationArgs {
    CreateChannel {
        room: String,
        #[serde(default)]
        topic: Option<String>,
        policy: ChannelHubAdminRoomPolicyArgs,
        #[serde(default)]
        join_key: Option<Secret>,
    },
    UpdateChannel {
        room: String,
        /// Complete topic value; an empty string explicitly clears it.
        topic: String,
        policy: ChannelHubAdminRoomPolicyArgs,
        #[serde(default)]
        join_key: Option<Secret>,
        #[serde(default)]
        clear_join_key: bool,
    },
    UnregisterChannel {
        room: String,
    },
    SetRoomRole {
        room: String,
        target_identity: String,
        role: ChannelHubAdminRoomRoleArgs,
        enabled: bool,
    },
    SetRoomBan {
        room: String,
        target_identity: String,
        banned: bool,
    },
    SetInvitation {
        room: String,
        target_identity: String,
        invited: bool,
    },
    Kick {
        room: String,
        target_identity: String,
    },
    SetHubBan {
        target_identity: String,
        banned: bool,
    },
}

/// Stable read model for the desktop hosting surface. Saved settings remain
/// available while the live service or the entire Reticulum runtime is down.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChannelHubOverview {
    pub supported: bool,
    /// Explicit opt-in for the operator UI and hosting command surface.
    pub hosting_enabled: bool,
    /// True once this Ratspeak identity has created a dedicated hub identity.
    pub created: bool,
    /// Stable public address, available even while the hub is stopped.
    pub destination_hash: Option<String>,
    pub settings: ChannelHubSettings,
    pub status: ChannelHubSnapshot,
}

/// Operator-editable hub settings. This is deliberately separate from the
/// live snapshot: saved configuration must remain readable while the network
/// and hub actor are stopped.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChannelHubSettings {
    pub enabled: bool,
    pub hub_name: String,
    pub greeting: String,
    pub announce_interval_secs: u64,
    pub recent_activity_retention_secs: u64,
}

/// Serializable hub status for IPC and the `channel_hub_snapshot` event.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChannelHubSnapshot {
    pub running: bool,
    pub hub_name: String,
    pub destination_hash: Option<String>,
    pub sessions: usize,
    pub welcomed_sessions: usize,
    pub rooms: usize,
    pub registered_rooms: usize,
    /// True while a durable registry write is outstanding.
    pub registry_degraded: bool,
    pub announce_interval_secs: u64,
    pub updated_at_ms: u64,
}

/// Stable, local-only Admin Center read model. It intentionally contains
/// actionable identity hashes and bounded message excerpts, so it is never
/// emitted on the global Activity/event bus and is never persisted.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChannelHubAdminSnapshot {
    pub model_version: u16,
    pub running: bool,
    pub generated_at_ms: u64,
    pub uptime_secs: u64,
    pub pending_sessions: usize,
    pub registry_degraded: bool,
    pub rooms: Vec<ChannelHubAdminRoom>,
    pub people: Vec<ChannelHubAdminPerson>,
    pub server_operators: Vec<String>,
    pub hub_bans: Vec<String>,
    pub stats: ChannelHubAdminStats,
    pub limits: ChannelHubAdminLimits,
    pub evidence_policy: ChannelHubEvidencePolicy,
    /// Newest first. The sequence is an opaque decimal string for JavaScript.
    pub evidence: Vec<ChannelHubEvidence>,
    /// Includes age, count, and byte-budget evictions during this hub run.
    pub evidence_evicted: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChannelHubAdminRoom {
    pub name: String,
    pub topic: Option<String>,
    pub registered: bool,
    /// Unique authenticated identities currently represented in the room.
    pub live_member_count: usize,
    /// Live links in the room; may exceed `live_member_count`.
    pub live_session_count: usize,
    pub modes: ChannelHubAdminRoomModes,
    pub operators: Vec<String>,
    pub voiced: Vec<String>,
    pub bans: Vec<String>,
    pub invitations: Vec<ChannelHubAdminInvitation>,
    pub last_used_ms: Option<u64>,
    pub save_pending: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChannelHubAdminRoomModes {
    pub invite_only: bool,
    pub join_key_configured: bool,
    pub moderated: bool,
    pub no_outside_messages: bool,
    pub private: bool,
    pub topic_operators_only: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChannelHubAdminInvitation {
    pub identity_hash: String,
    pub expires_at_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChannelHubAdminPerson {
    pub identity_hash: String,
    pub nickname: Option<String>,
    pub session_count: usize,
    pub welcomed_session_count: usize,
    /// Age of the oldest live session for this identity.
    pub connected_for_secs: u64,
    pub rooms: Vec<String>,
    pub server_operator: bool,
    pub room_operator_in: Vec<String>,
    pub voiced_in: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChannelHubAdminStats {
    pub joins: u64,
    pub parts: u64,
    pub messages_forwarded: u64,
    pub notices_forwarded: u64,
    pub actions_forwarded: u64,
    pub direct_notices: u64,
    pub pings_out: u64,
    pub pongs_in: u64,
    pub rate_limited: u64,
    pub bad_packets: u64,
    pub duplicates: u64,
    pub resources_received: u64,
    pub resource_bytes_received: u64,
    pub resources_rejected: u64,
    pub oversize: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChannelHubAdminLimits {
    pub max_registered_rooms: usize,
    pub max_rooms_per_session: usize,
    pub max_message_body_bytes: usize,
    pub rate_messages_per_minute: usize,
    pub invite_timeout_secs: u64,
    pub rejoin_grace_secs: u64,
    pub max_resource_notice_bytes: usize,
    pub max_resource_bytes: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChannelHubEvidencePolicy {
    pub retention_secs: u64,
    pub max_events: usize,
    pub max_estimated_bytes: usize,
    pub max_excerpt_bytes: usize,
    pub persistent: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChannelHubEvidence {
    pub sequence: String,
    pub observed_at_ms: u64,
    pub kind: ChannelHubEvidenceKind,
    pub action: Option<ChannelHubEvidenceAction>,
    pub count: Option<u64>,
    pub room: Option<String>,
    pub source_identity_hash: Option<String>,
    pub source_nickname: Option<String>,
    pub target_identity_hash: Option<String>,
    /// Display-sanitized and byte-bounded; absent for non-content evidence.
    pub excerpt: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum ChannelHubEvidenceKind {
    Message,
    Action,
    Notice,
    Join,
    Part,
    Moderation,
    Trust,
    Service,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum ChannelHubEvidenceAction {
    Register,
    Unregister,
    Topic,
    Mode,
    Op,
    Deop,
    Voice,
    Devoice,
    Ban,
    Unban,
    Kick,
    Invite,
    Uninvite,
    KlineAdded,
    KlineRemoved,
    AnnounceFailed,
    EnvelopeOversize,
    SendFailed,
}
