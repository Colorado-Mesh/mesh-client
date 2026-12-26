//! RRC channels: hubs, rooms, history and the public-channel directory.
//! Share links are the messenger's own and are not host commands.

use serde::{Deserialize, Serialize};

crate::commands! {
    GetChannels = "api_channels" {} -> ChannelsSnapshot;
    DiscoverChannelHubs = "discover_channel_hubs" {} -> Vec<DiscoveredChannelHub>;
    RefreshChannelDirectory = "refresh_channel_directory" {} -> ChannelsSnapshot;
    ConnectChannelHub = "connect_channel_hub" { args: ConnectChannelHubArgs } -> ChannelsSnapshot;
    DisconnectChannelHub = "disconnect_channel_hub" {} -> ChannelsSnapshot;
    ListSavedChannelHubs = "api_saved_channel_hubs" {} -> Vec<SavedChannelHub>;
    SaveChannelHub = "save_channel_hub" { args: SaveChannelHubArgs } -> ChannelHubSaved;
    RemoveSavedChannelHub = "remove_saved_channel_hub" { args: RemoveChannelHubArgs } -> ChannelHubRemoved;
    ListSavedChannelRooms = "api_saved_channel_rooms" { args: SavedChannelRoomsArgs } -> Vec<SavedChannelRoom>;
    SaveChannelRoom = "save_channel_room" { args: SaveChannelRoomArgs } -> ChannelRoomSaved;
    RemoveSavedChannelRoom = "remove_saved_channel_room" {
        args: RemoveChannelRoomArgs,
    } -> ChannelRoomRemoved;
    GetChannelRoomIndex = "api_channel_room_index" {} -> Vec<ChannelRoomIndexEntry>;
    JoinChannel = "join_channel" { args: JoinChannelArgs } -> RoomTransition;
    PartChannel = "part_channel" { args: ChannelRoomArgs } -> RoomTransition;
    /// `/join` and `/part` stay local and report their room change.
    SendChannelMessage = "send_channel_message" {
        args: SendChannelMessageArgs,
    } -> ChannelSendOutcome;
    GetChannelHistory = "api_channel_history" { args: ChannelHistoryArgs } -> ChannelHistoryPage;
    GetChannelParticipants = "api_channel_participants" { args: ChannelParticipantsArgs } -> ChannelParticipantPage;
    GetChannelUnread = "api_channel_unread" {} -> ChannelUnreadSummary;
    MarkChannelRoomRead = "mark_channel_room_read" { args: MarkChannelRoomReadArgs } -> ChannelRoomStateUpdate;
    SetChannelRoomNotificationLevel = "set_channel_room_notification_level" {
        args: SetChannelRoomNotificationLevelArgs,
    } -> ChannelRoomStateUpdate;
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ConnectChannelHubArgs {
    pub destination_hash: String,
    pub nickname: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct SaveChannelHubArgs {
    pub destination_hash: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub nickname: String,
    #[serde(default)]
    pub connected: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct SavedChannelRoomsArgs {
    pub hub_destination_hash: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct SaveChannelRoomArgs {
    pub hub_destination_hash: String,
    pub room: String,
    #[serde(default)]
    pub topic: Option<String>,
    #[serde(default)]
    pub joined: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct RemoveChannelHubArgs {
    pub destination_hash: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct RemoveChannelRoomArgs {
    pub hub_destination_hash: String,
    pub room: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct JoinChannelArgs {
    pub room: String,
    #[serde(default)]
    pub key: Option<String>,
    #[serde(default = "default_true")]
    pub remember_key: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChannelRoomArgs {
    pub room: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct SendChannelMessageArgs {
    pub room: String,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChannelHistoryArgs {
    pub hub_destination_hash: String,
    pub room: String,
    #[serde(default)]
    pub before: Option<String>,
    #[serde(default)]
    pub after: Option<String>,
    #[serde(default)]
    pub limit: Option<usize>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChannelParticipantsArgs {
    pub hub_destination_hash: String,
    pub room: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct MarkChannelRoomReadArgs {
    pub hub_destination_hash: String,
    pub room: String,
    pub through: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct SetChannelRoomNotificationLevelArgs {
    pub hub_destination_hash: String,
    pub room: String,
    pub notification_level: ChannelRoomNotificationLevel,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum ChannelRoomNotificationLevel {
    All,
    #[default]
    Mentions,
    Mute,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum ChannelHistoryKind {
    Message,
    Notice,
    Action,
    Join,
    Part,
    Error,
    System,
}

/// One stored transcript item. The opaque decimal sequence is serialized as a
/// string so JavaScript cannot round a 64-bit SQLite cursor.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChannelHistoryEvent {
    pub sequence: String,
    pub hub_destination_hash: String,
    pub room_name: String,
    pub event_id: String,
    pub kind: ChannelHistoryKind,
    pub timestamp_ms: u64,
    pub recorded_at_ms: u64,
    pub source_hash: Option<String>,
    /// Presentation-only LXMF destination derived by the command layer.
    pub source_lxmf_hash: Option<String>,
    pub nickname: Option<String>,
    pub text: String,
    pub ours: bool,
    pub mentioned: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChannelHistoryPage {
    pub items: Vec<ChannelHistoryEvent>,
    pub next_before: Option<String>,
    /// Last sequence in this page: an exclusive forward cursor to catch up
    /// without reloading or trusting peer timestamps.
    pub next_after: Option<String>,
    pub has_more: bool,
}

/// One non-local participant observed in retained room history. Not an
/// online-presence claim: it powers "Seen here" when a peer is absent from
/// the current hub roster.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChannelParticipantSummary {
    pub identity_hash: Option<String>,
    /// Presentation-only LXMF destination derived by the command layer.
    pub lxmf_hash: Option<String>,
    pub nickname: Option<String>,
    /// Local receipt time of the newest retained event for this participant.
    pub last_seen_at_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChannelParticipantPage {
    pub participants: Vec<ChannelParticipantSummary>,
    pub omitted_count: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChannelRoomReadState {
    pub hub_destination_hash: String,
    pub room_name: String,
    pub last_read_sequence: String,
    pub notification_level: ChannelRoomNotificationLevel,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChannelRoomUnread {
    pub hub_destination_hash: String,
    pub room_name: String,
    pub unread_count: u64,
    pub mention_count: u64,
    pub notification_level: ChannelRoomNotificationLevel,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChannelUnreadSummary {
    pub rooms: Vec<ChannelRoomUnread>,
    /// All unread retained room traffic, including muted rooms.
    pub unread_total: u64,
    /// All unread exact mentions, including muted rooms.
    pub mention_total: u64,
    /// Events allowed to request attention by each room's policy.
    pub attention_total: u64,
}

/// A room's read state together with the summary it changed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChannelRoomStateUpdate {
    pub room: ChannelRoomReadState,
    pub unread: ChannelUnreadSummary,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct SavedChannelHub {
    pub destination_hash: String,
    pub label: String,
    pub nickname: String,
    pub added_at: f64,
    pub last_connected: f64,
    /// Durable scheduler intent, distinct from an observed live Link.
    pub desired_connected: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct SavedChannelRoom {
    pub hub_destination_hash: String,
    pub room_name: String,
    pub added_at: f64,
    pub last_joined: f64,
    /// Durable scheduler intent, distinct from hub-confirmed membership.
    pub desired_joined: bool,
    /// Non-secret recovery hint: a desired protected room without ciphertext
    /// waits for user input instead of retrying a keyless JOIN forever.
    pub join_key_required: bool,
}

/// One room in the client-local Channels browser: the union of bookmarks and
/// retained history, so forgetting a hub never hides its retained transcript.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChannelRoomIndexEntry {
    pub hub_destination_hash: String,
    pub room_name: String,
    pub last_joined: f64,
    pub latest_recorded_at_ms: Option<u64>,
    pub saved: bool,
    pub has_history: bool,
    pub topic: Option<String>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum ChannelsPhase {
    Unavailable,
    #[default]
    Offline,
    Resolving,
    Connecting,
    AwaitingWelcome,
    Reconnecting,
    Active,
    Stale,
    Error,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum ChannelRoomPhase {
    Joining,
    Joined,
    Parting,
    Error,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum ChannelItemKind {
    Message,
    Notice,
    Action,
    Join,
    Part,
    Error,
    System,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChannelHubLimitsSnapshot {
    pub max_nick_bytes: Option<usize>,
    pub max_room_name_bytes: Option<usize>,
    pub max_message_body_bytes: Option<usize>,
    pub max_rooms_per_session: Option<usize>,
    pub rate_messages_per_minute: Option<usize>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChannelHubCapabilitiesSnapshot {
    pub actions: bool,
    pub direct_notices: bool,
    /// The hub negotiated bounded Resource envelopes. Ratspeak currently
    /// accepts only authenticated roomless `motd` guidance under a 16 KiB cap.
    pub resource_envelopes: bool,
    /// The hub can retain a short identity-bound `+i` rejoin grant. This says
    /// nothing about `+k`; a reconnect still needs the room key.
    pub rejoin_grace: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChannelHubSnapshot {
    pub destination_hash: String,
    pub identity_hash: Option<String>,
    pub announced_name: Option<String>,
    pub name: Option<String>,
    pub version: Option<String>,
    pub hops: Option<u8>,
    pub link_mdu: Option<usize>,
    pub connected_at_ms: Option<u64>,
    pub capabilities: ChannelHubCapabilitiesSnapshot,
    pub limits: ChannelHubLimitsSnapshot,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChannelMemberSnapshot {
    /// Stable Reticulum identity hash from a hub roster or the reported source
    /// of observed room content. Some hubs omit both, leaving only a nickname.
    pub identity_hash: Option<String>,
    /// Canonical `lxmf.delivery` destination derived from `identity_hash`.
    pub lxmf_hash: Option<String>,
    pub nickname: Option<String>,
    pub is_self: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChannelTranscriptItem {
    pub id: String,
    pub kind: ChannelItemKind,
    pub timestamp_ms: u64,
    pub source_hash: Option<String>,
    /// Canonical `lxmf.delivery` destination derived from `source_hash`.
    pub source_lxmf_hash: Option<String>,
    pub nickname: Option<String>,
    pub text: String,
    pub ours: bool,
    pub mentioned: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum ChannelHubGreetingDelivery {
    /// One or more roomless NOTICE packets. RRC does not frame a NOTICE burst,
    /// so this is useful guidance but not proof that every configured byte
    /// arrived.
    Notice,
    /// A bounded Resource whose announced and delivered bytes were validated.
    Resource,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum ChannelHubGreetingCompleteness {
    /// The transfer supplied an exact byte count and completed validation.
    Complete,
    /// Packet fallback has no protocol-level final-fragment marker.
    Unframed,
}

/// Authenticated Link-scoped hub guidance, deliberately separate from room
/// transcript and local history. It is neither a room message nor a claim that
/// the client possesses a formally versioned rules document.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChannelHubGreetingSnapshot {
    pub text: String,
    pub received_at_ms: u64,
    pub source_hash: String,
    pub delivery: ChannelHubGreetingDelivery,
    pub completeness: ChannelHubGreetingCompleteness,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChannelRoomSnapshot {
    pub name: String,
    pub phase: ChannelRoomPhase,
    /// Wall-clock time when the current room transition began. This lets the
    /// UI explain an in-flight JOIN/PART without persisting session state.
    pub phase_started_at_ms: u64,
    pub members: Vec<ChannelMemberSnapshot>,
    /// False means the hub did not advertise the optional JOINED member list;
    /// the visible members are then best-effort live observations only.
    pub members_complete: bool,
    /// Hub-local room metadata reported after JOIN. These fields are advisory:
    /// RRC itself does not standardize room registration, modes, or topics.
    pub registered: Option<bool>,
    pub modes: Option<String>,
    pub topic: Option<String>,
    pub transcript: Vec<ChannelTranscriptItem>,
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum ChannelsDurabilityPhase {
    #[default]
    Loading,
    Ready,
    Degraded,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum ChannelRecoveryPhase {
    #[default]
    Idle,
    Scheduled,
    Connecting,
    Rejoining,
    Blocked,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChannelHubRecoverySnapshot {
    pub phase: ChannelRecoveryPhase,
    /// Consecutive failed attempts or short-lived sessions.
    pub attempt: u32,
    pub next_attempt_at_ms: Option<u64>,
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChannelsDurabilitySnapshot {
    pub phase: ChannelsDurabilityPhase,
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum ChannelsHistoryPhase {
    #[default]
    Loading,
    Ready,
    Pending,
    Degraded,
    Unavailable,
}

/// Health of the independent local append log. It is deliberately separate
/// from bookmark durability: a bookmark can save while transcript writes are
/// retrying, and neither status is proof of live hub membership.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChannelsHistorySnapshot {
    pub phase: ChannelsHistoryPhase,
    pub pending_events: usize,
    pub dropped_events: u64,
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChannelDesiredRoomSnapshot {
    pub name: String,
    pub joined: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChannelHubDesiredSnapshot {
    /// User intent, not proof that a Link currently exists.
    pub connected: bool,
    pub nickname: Option<String>,
    pub rooms: Vec<ChannelDesiredRoomSnapshot>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChannelDurableRoomSnapshot {
    pub name: String,
    pub added_at_ms: u64,
    pub last_joined_at_ms: u64,
    pub desired_joined: bool,
    pub join_key_required: bool,
    /// Availability only. Ciphertext and seal metadata never cross IPC.
    pub has_stored_join_key: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChannelHubDurableSnapshot {
    pub saved: bool,
    pub label: String,
    pub nickname: String,
    pub added_at_ms: u64,
    pub last_connected_at_ms: u64,
    pub rooms: Vec<ChannelDurableRoomSnapshot>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChannelObservedRoomSnapshot {
    pub name: String,
    pub phase: ChannelRoomPhase,
    pub member_count: usize,
    pub members_complete: bool,
    pub registered: Option<bool>,
    pub modes: Option<String>,
    pub topic: Option<String>,
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum ChannelRoomDirectoryPhase {
    #[default]
    Idle,
    Loading,
    Ready,
    Error,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChannelDirectoryRoomSnapshot {
    pub name: String,
    pub topic: Option<String>,
}

/// A Link-scoped interpretation of the reference `/list` NOTICE. It is
/// observation only: never a bookmark, membership claim, or hub backlog.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChannelRoomDirectorySnapshot {
    pub phase: ChannelRoomDirectoryPhase,
    pub rooms: Vec<ChannelDirectoryRoomSnapshot>,
    /// False when a constrained hub explicitly reports that entries were
    /// omitted from its single-packet compatibility response.
    pub complete: bool,
    pub omitted_count: usize,
    pub refreshed_at_ms: Option<u64>,
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChannelHubObservedSnapshot {
    /// Network observation, never a desired-state alias.
    pub phase: ChannelsPhase,
    pub nickname: Option<String>,
    pub hub: ChannelHubSnapshot,
    pub rooms: Vec<ChannelObservedRoomSnapshot>,
    pub directory: ChannelRoomDirectorySnapshot,
    /// Link-scoped authenticated welcome/guidance for this exact hub.
    pub greeting: Option<ChannelHubGreetingSnapshot>,
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChannelClientHubStateSnapshot {
    pub destination_hash: String,
    pub desired: ChannelHubDesiredSnapshot,
    pub observed: Option<ChannelHubObservedSnapshot>,
    pub durable: ChannelHubDurableSnapshot,
    pub recovery: ChannelHubRecoverySnapshot,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChannelsSnapshot {
    pub protocol_version: String,
    pub service_model_version: u16,
    /// Process-local manager lifetime. Higher generations supersede every
    /// snapshot emitted by a retired manager.
    pub generation: u64,
    /// Strictly increasing state version within one manager generation.
    pub revision: u64,
    /// Hard scheduler ceiling, separate from how many hubs are remembered.
    pub connection_budget: usize,
    /// The hub the user wants the scheduler to service. It survives an
    /// unexpected Link close; explicit disconnect clears it.
    pub selected_hub_destination: Option<String>,
    /// Hub-keyed desired/observed/durable service state. The legacy live
    /// projection below remains during the frontend migration.
    pub hubs: Vec<ChannelClientHubStateSnapshot>,
    pub durability: ChannelsDurabilitySnapshot,
    pub history: ChannelsHistorySnapshot,
    pub phase: ChannelsPhase,
    pub nickname: Option<String>,
    pub hub: Option<ChannelHubSnapshot>,
    pub rooms: Vec<ChannelRoomSnapshot>,
    /// Public rooms currently advertised by the authenticated hub. This is
    /// cleared with the Link and is intentionally never persisted.
    pub directory: ChannelRoomDirectorySnapshot,
    /// Authenticated roomless hub guidance after WELCOME. Resource delivery is
    /// complete; NOTICE fallback remains explicitly unframed.
    pub hub_greeting: Option<ChannelHubGreetingSnapshot>,
    pub notices: Vec<ChannelTranscriptItem>,
    pub last_error: Option<String>,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct DiscoveredChannelHub {
    pub destination_hash: String,
    pub identity_hash: Option<String>,
    pub announced_name: Option<String>,
    /// Unknown for a hub restored without its last announce facts.
    pub hops: Option<u8>,
    pub last_seen: f64,
    pub is_path_response: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChannelHubSaved {
    pub destination_hash: String,
    pub saved: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChannelRoomSaved {
    pub room: String,
    pub saved: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChannelHubRemoved {
    pub destination_hash: String,
    /// False when it was not saved.
    pub removed: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChannelRoomRemoved {
    pub room: String,
    /// False when it was not saved.
    pub removed: bool,
}

/// A room change underway and the snapshot after it began. One flag is set;
/// each is sent only when true.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct RoomTransition {
    pub room: String,
    pub snapshot: ChannelsSnapshot,
    #[serde(default, skip_serializing_if = "crate::is_false")]
    pub joining: bool,
    #[serde(default, skip_serializing_if = "crate::is_false")]
    pub already_joined: bool,
    #[serde(default, skip_serializing_if = "crate::is_false")]
    pub parting: bool,
    #[serde(default, skip_serializing_if = "crate::is_false")]
    pub already_parting: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChannelSendOutcome {
    pub accepted: bool,
    /// Set when the text was a local `/join` or `/part`.
    #[serde(flatten)]
    pub local: Option<LocalRoomCommand>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct LocalRoomCommand {
    pub local_command: LocalCommand,
    #[serde(flatten)]
    pub transition: RoomTransition,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum LocalCommand {
    Join,
    Part,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn snapshot() -> ChannelsSnapshot {
        ChannelsSnapshot {
            protocol_version: "0.1.3".into(),
            service_model_version: 3,
            generation: 1,
            revision: 1,
            connection_budget: 1,
            selected_hub_destination: None,
            hubs: Vec::new(),
            durability: ChannelsDurabilitySnapshot::default(),
            history: ChannelsHistorySnapshot::default(),
            phase: ChannelsPhase::Offline,
            nickname: None,
            hub: None,
            rooms: Vec::new(),
            directory: ChannelRoomDirectorySnapshot::default(),
            hub_greeting: None,
            notices: Vec::new(),
            last_error: None,
            updated_at_ms: 0,
        }
    }

    #[test]
    fn local_commands_report_their_room_change_beside_the_send() {
        let sent = ChannelSendOutcome {
            accepted: true,
            local: None,
        };
        assert_eq!(
            serde_json::to_value(&sent).unwrap(),
            json!({"accepted": true})
        );
        assert_eq!(
            serde_json::from_value::<ChannelSendOutcome>(json!({"accepted": true})).unwrap(),
            sent
        );

        let joined = ChannelSendOutcome {
            accepted: true,
            local: Some(LocalRoomCommand {
                local_command: LocalCommand::Join,
                transition: RoomTransition {
                    room: "#mesh".into(),
                    snapshot: snapshot(),
                    joining: false,
                    already_joined: true,
                    parting: false,
                    already_parting: false,
                },
            }),
        };
        let wire = serde_json::to_value(&joined).unwrap();
        assert_eq!(
            wire.as_object().unwrap().keys().collect::<Vec<_>>(),
            [
                "accepted",
                "already_joined",
                "local_command",
                "room",
                "snapshot"
            ]
        );
        assert_eq!(wire["local_command"], "join");
        assert_eq!(wire["already_joined"], true);
        assert_eq!(
            serde_json::from_value::<ChannelSendOutcome>(wire).unwrap(),
            joined
        );
    }
}
