//! The network app's Activity feed: masked, versioned records of what the
//! network did. Identifiers arrive as capture-scoped pseudonyms, never raw.

use serde::{Deserialize, Deserializer, Serialize, Serializer};

use crate::Secret;

crate::commands! {
    GetActivityStatus = "activity_status" {} -> ActivityStatus;
    StartActivity = "activity_start" {} -> ActivityStatus;
    StopActivity = "activity_stop" {} -> ActivityStatus;
    ResumeActivity = "activity_resume" {} -> ActivityStatus;
    SetActivityProfile = "activity_set_profile" { args: ActivitySetProfileArgs } -> ActivityStatus;
    GetMessageToken = "activity_message_token" { args: crate::messaging::MessageIdArgs } -> ActivityMessageToken;
    /// Drop every record held.
    ClearActivity = "activity_clear" {} -> ActivityStatus;
    /// Records after a cursor, bounded by count and bytes.
    ReplayActivity = "activity_replay" { args: ActivityReplayArgs } -> ActivityReplayResult;
    /// One masked identifier or endpoint of a record, unmasked.
    RevealActivityField = "activity_reveal" { args: ActivityRevealArgs } -> ActivityRevealResult;
    /// One record as safe-copy JSON: what Copy details puts on the clipboard,
    /// with no raw identifier, endpoint or local label.
    GetActivitySafeCopy = "activity_safe_copy" { args: ActivityEventArgs } -> ActivitySafeCopyResult;
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ActivityMessageToken {
    pub capture_session: Option<String>,
    pub token: Option<String>,
}

/// Sequences and cursors are canonical decimal strings.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct ActivityReplayArgs {
    pub capture_session: String,
    /// From the oldest record when absent.
    #[serde(default)]
    pub after: Option<String>,
    pub max_events: usize,
    pub max_bytes: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct ActivityRevealArgs {
    pub capture_session: String,
    pub sequence: String,
    /// An attribute key, such as `destination`.
    pub field: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct ActivityEventArgs {
    pub capture_session: String,
    pub sequence: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(tag = "result", rename_all = "snake_case")]
pub enum ActivitySafeCopyResult {
    Found {
        version: u8,
        json: String,
    },
    NotFound {
        version: u8,
    },
    SessionMismatch {
        version: u8,
        status: Box<ActivityStatus>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct ActivitySetProfileArgs {
    /// `normal` or `trace`.
    pub profile: String,
    /// Omission is identical to `"platform_default"`.
    #[serde(default)]
    pub duration: Option<ActivityTraceDurationArgs>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(untagged)]
pub enum ActivityTraceDurationArgs {
    /// `platform_default` or `until_stopped`.
    Mode(String),
    /// `{ "limited": { "seconds": "600" } }`.
    Limited(ActivityLimitedTraceEnvelope),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct ActivityLimitedTraceEnvelope {
    pub limited: ActivityLimitedTraceArgs,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct ActivityLimitedTraceArgs {
    /// Canonical decimal-string u64 in the inclusive range 1 second to 24 hours.
    pub seconds: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(tag = "result", rename_all = "snake_case")]
pub enum ActivityReplayResult {
    Page {
        page: ActivityReplay,
    },
    /// The session changed; start over from its status.
    SessionMismatch {
        status: ActivityStatus,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ActivityReplay {
    pub version: u8,
    pub capture_session: String,
    pub events: Vec<ActivityRecord>,
    pub oldest: Option<DecimalU64>,
    pub latest: Option<DecimalU64>,
    /// The next page's cursor.
    pub next_after: Option<DecimalU64>,
    pub has_more: bool,
    /// Records after the cursor were evicted before this page.
    pub gap: bool,
    pub status_counters: ActivityCounters,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(tag = "result", rename_all = "snake_case")]
pub enum ActivityRevealResult {
    Identifier {
        version: u8,
        key: ActivityAttributeKey,
        kind: IdentifierKind,
        value: Secret,
    },
    Endpoint {
        version: u8,
        key: ActivityAttributeKey,
        class: EndpointClass,
        value: Secret,
    },
    NotRevealable {
        version: u8,
    },
    NotFound {
        version: u8,
    },
    SessionMismatch {
        version: u8,
        status: Box<ActivityStatus>,
    },
}

/// A `u64` sent as a decimal string, so JavaScript never rounds it.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct DecimalU64(pub u64);

impl Serialize for DecimalU64 {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_str(&self.0)
    }
}

impl<'de> Deserialize<'de> for DecimalU64 {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let text = String::deserialize(deserializer)?;
        text.parse().map(Self).map_err(serde::de::Error::custom)
    }
}

#[cfg(feature = "schema")]
impl schemars::JsonSchema for DecimalU64 {
    fn inline_schema() -> bool {
        true
    }

    fn schema_name() -> std::borrow::Cow<'static, str> {
        "DecimalU64".into()
    }

    fn json_schema(_: &mut schemars::SchemaGenerator) -> schemars::Schema {
        schemars::json_schema!({ "type": "string", "pattern": "^[0-9]+$" })
    }
}

/// New Activity records, in sequence order.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ActivityBatch {
    pub version: u8,
    pub capture_session: String,
    pub first_sequence: DecimalU64,
    pub last_sequence: DecimalU64,
    pub events: Vec<ActivityRecord>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ActivityRecord {
    pub version: u8,
    pub sequence: DecimalU64,
    pub capture_session: String,
    pub capture_generation: DecimalU64,
    pub timestamp_unix_ms: u64,
    pub elapsed_ms: u64,
    pub area: ActivityArea,
    pub kind: String,
    pub severity: ActivitySeverity,
    pub capture_profile: CaptureProfile,
    pub direction: ActivityDirection,
    pub outcome: ActivityOutcome,
    pub summary_code: String,
    pub attributes: Vec<ActivityAttribute>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub correlation_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_sequence: Option<DecimalU64>,
    /// Records merged into this one.
    pub count: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub first_timestamp_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_timestamp_ms: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ActivityAttribute {
    pub key: ActivityAttributeKey,
    pub value: ActivityValue,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(tag = "type", content = "value", rename_all = "snake_case")]
pub enum ActivityValue {
    Boolean(bool),
    Code(String),
    Endpoint(MaskedEndpoint),
    Identifier(MaskedIdentifier),
    /// A local connection's own name, shown as written; safe copies leave it out.
    Label(String),
    Signed(i64),
    Unsigned(u64),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct MaskedEndpoint {
    pub class: EndpointClass,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct MaskedIdentifier {
    pub kind: IdentifierKind,
    /// Keyed to this capture session; it cannot be reversed.
    pub pseudonym: String,
    /// A short first-seen number for display.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ordinal: Option<u32>,
}

/// The recorder's state; its counters are exact decimal strings.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ActivityStatus {
    pub version: u8,
    pub capture_session: Option<String>,
    pub state: CaptureState,
    pub profile: Option<CaptureProfile>,
    pub ingress_generation: DecimalU64,
    pub oldest: Option<DecimalU64>,
    pub latest: Option<DecimalU64>,
    pub worker_state: WorkerState,
    pub worker_epoch: DecimalU64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trace: Option<TraceState>,
    pub counters: ActivityCounters,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ActivityCounters {
    pub ingress_full: String,
    pub rate_limited: String,
    pub oversized_invalid_rejected: String,
    pub count_limit_evicted_events: String,
    pub byte_limit_evicted_events: String,
    pub ipc_failure: String,
    pub replay_gap: String,
    pub coalesced_inputs: String,
    pub worker_recovery: String,
}

/// The feed restarted from nothing: drop every record held.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ActivityBoundary {
    pub version: u8,
    /// Always `hard_reset`.
    pub kind: String,
    pub identity_generation: String,
    pub capture_generation: String,
    pub status: ActivityStatus,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum CaptureState {
    Off,
    Capturing,
    Stopped,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum WorkerState {
    Starting,
    Running,
    Recovering,
    Recovered,
    Unavailable,
    Shutdown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(tag = "mode", rename_all = "snake_case")]
pub enum TraceState {
    Limited { remaining_ms: u64 },
    UntilStopped,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum ActivityArea {
    Network,
    Interfaces,
    Links,
    Messages,
    Channels,
    Calls,
    Apps,
    Ratspeak,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum ActivitySeverity {
    Info,
    Warning,
    Error,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum CaptureProfile {
    Normal,
    Trace,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum ActivityDirection {
    Local,
    Inbound,
    Outbound,
    None,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum ActivityOutcome {
    Started,
    Progress,
    Success,
    Degraded,
    Rejected,
    Failed,
    TimedOut,
    Dropped,
    None,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum ActivityAttributeKey {
    App,
    Attempts,
    ByteLength,
    Capability,
    Command,
    Count,
    Destination,
    DroppedCount,
    Duplicate,
    DurationMs,
    Endpoint,
    EvictedCount,
    Hops,
    Hub,
    Identity,
    Interface,
    InterfaceClass,
    Link,
    MaxMessageBytes,
    MaxNickBytes,
    MaxRoomBytes,
    MaxRooms,
    Mdu,
    Message,
    Method,
    Percent,
    Profile,
    ProtocolVersion,
    RatePerMinute,
    RejectedCount,
    Reason,
    Room,
    RttMs,
    SampledCount,
    Session,
    SourceArea,
    State,
    StoppedBeforeMs,
    TimeSpanMs,
    Validation,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum IdentifierKind {
    Destination,
    Hub,
    Identity,
    Link,
    Message,
    Peer,
    Room,
    Session,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum EndpointClass {
    Bluetooth,
    Local,
    Serial,
    Tcp,
    Udp,
    Unknown,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_revealed_value_travels_plain_but_never_prints() {
        let revealed = ActivityRevealResult::Identifier {
            version: 1,
            key: ActivityAttributeKey::Destination,
            kind: IdentifierKind::Destination,
            value: Secret::new("31".repeat(16)),
        };
        assert!(!format!("{revealed:?}").contains("3131"));
        let wire = json!({
            "result": "identifier", "version": 1, "key": "destination", "kind": "destination",
            "value": "31".repeat(16),
        });
        assert_eq!(serde_json::to_value(&revealed).unwrap(), wire);
        assert_eq!(
            serde_json::from_value::<ActivityRevealResult>(wire).unwrap(),
            revealed
        );
    }
}
