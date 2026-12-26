//! Calls and voice memos over LXST. Audio runs in the host; apps show it.
//! A host without a microphone and speaker of its own (a phone) records and
//! plays through an app's attached audio device. A host built without voice
//! registers none of these.

use serde::{Deserialize, Serialize};

use crate::Ack;
use crate::messaging::SendOutcome;

crate::commands! {
    GetVoiceStatus = "voice_status" {} -> VoiceStatus;
    /// The active identity's calls, newest first; `before` (Unix seconds)
    /// pages back. `limit` defaults to 50, at most 200.
    GetCallHistory = "api_call_history" { limit: Option<u32>, before: Option<f64> } -> CallHistory;
    /// Missed calls up to `until` (Unix seconds) count as seen.
    MarkCallsSeen = "call_log_mark_seen" { until: f64 } -> CallLogSummary;
    StartCall = "voice_call" { args: VoiceCallArgs } -> CallStarted;
    AnswerCall = "voice_answer" { args: VoiceAnswerArgs } -> CallAnswered;
    RejectCall = "voice_reject" {} -> CallHungUp;
    HangUp = "voice_hangup" {} -> CallHungUp;
    SetMicrophoneMuted = "voice_set_microphone_muted" {
        args: VoiceSetMicrophoneMutedArgs,
    } -> MicrophoneState;
    /// Push-to-talk; `serial` orders presses that race.
    SetTalk = "voice_set_talk" { args: VoiceSetTalkArgs } -> MicrophoneState;
    RestartSpeaker = "voice_restart_speaker" { args: VoiceRestartSpeakerArgs } -> SpeakerRestarted;
    /// Asks for the microphone for the host, which records calls and voice
    /// messages; macOS asks once, attributed to the host's helper.
    RequestMicrophoneAccess = "voice_microphone_access" {} -> MicrophoneAccess;

    StartVoiceMemo = "voice_memo_start" { args: Option<VoiceMemoStartArgs> } -> VoiceMemoStatus;
    PauseVoiceMemo = "voice_memo_pause" { args: VoiceMemoPauseArgs } -> VoiceMemoStatus;
    StopVoiceMemo = "voice_memo_stop" { args: VoiceMemoSessionArgs } -> VoiceMemoDraftResponse;
    CancelVoiceMemo = "voice_memo_cancel" { args: VoiceMemoSessionArgs } -> VoiceMemoCancelled;
    GetVoiceMemoStatus = "voice_memo_status" {} -> VoiceMemoStatus;
    SendVoiceMessage = "send_lxmf_voice_message" { args: SendLxmfVoiceMessageArgs } -> SendOutcome;
    DecodeVoiceMemoData = "voice_memo_decode_data" { args: VoiceMemoDecodeDataArgs } -> VoiceMemoPlaybackResponse;
    DecodeStoredVoiceMemo = "voice_memo_decode_stored" { args: VoiceMemoDecodeStoredArgs } -> VoiceMemoPlaybackResponse;
    InspectStoredVoiceMemo = "voice_memo_inspect_stored" {
        args: VoiceMemoDecodeStoredArgs,
    } -> VoiceMemoMetadata;
    /// Native playback on mobile; desktop plays in the window.
    StartVoiceMemoPlayback = "voice_memo_playback_start" {
        args: VoiceMemoPlaybackStartArgs,
    } -> VoicePlaybackStarted;
    StopVoiceMemoPlayback = "voice_memo_playback_session_stop" {
        args: VoiceMemoPlaybackLeaseArgs,
    } -> VoicePlaybackStopped;

    /// This connection becomes the audio device for calls and voice messages;
    /// the latest attach wins, and closing the connection releases it. Needs
    /// protocol 1.1, which carries the streams.
    AttachAudio = "audio_attach" {} -> Ack;
    DetachAudio = "audio_detach" {} -> Ack;
    /// The device has played `frames` 20 ms frames of `stream` in all since
    /// its `audio_open`.
    ReportAudioPlayed = "audio_played" { stream: u32, frames: u64 } -> Ack;
    /// The device's system took its audio from `stream` (a phone call,
    /// another app): a voice message's recording ends and the host sends
    /// `voice_memo_interrupted`, its playback ends as if finished; a call
    /// carries on.
    ReportAudioInterrupted = "audio_interrupted" { stream: u32 } -> Ack;
    /// What the device counted for a call's streams since their
    /// `audio_open`: every few seconds while they run and once as they
    /// close. The host folds it into its call audio summary.
    ReportAudioStats = "audio_stats" { stats: AudioDeviceStats } -> Ack;
    /// The device is on another call (a phone or FaceTime call): while any
    /// connection says so, a call that arrives gets busy. Closing the
    /// connection takes its word back.
    SetExternalBusy = "voice_set_external_busy" { busy: bool } -> Ack;
}

/// A device's counts for one opening's streams, in 20 ms frames, since its
/// `audio_open`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct AudioDeviceStats {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stream_in: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stream_out: Option<u32>,
    /// Frames of `stream_out` that reached the device.
    #[serde(default)]
    pub received: u64,
    /// Frames it played out.
    #[serde(default)]
    pub played: u64,
    /// Times its playback ran dry.
    #[serde(default)]
    pub underruns: u64,
    /// Frames it dropped: past its queue, or with nothing open to play them.
    #[serde(default)]
    pub dropped: u64,
    /// Frames it recorded and sent on `stream_in`.
    #[serde(default)]
    pub captured: u64,
    /// Recorded frames its connection could not take.
    #[serde(default)]
    pub unsent: u64,
    /// Times it started its audio again for the same streams (a new route or
    /// format, the microphone tried again).
    #[serde(default)]
    pub restarts: u64,
    /// The last count, sent as the streams closed.
    #[serde(default)]
    pub closed: bool,
}

/// What the host opens audio streams for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum AudioPurpose {
    Call,
    MemoRecord,
    MemoPlay,
}

/// The host opened streams on the attached device: it records into
/// `stream_in` and plays `stream_out`. Frames are signed 16-bit
/// little-endian PCM of `channels` at `sample_rate`, `frame_ms` long.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct AudioOpen {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stream_in: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stream_out: Option<u32>,
    pub purpose: AudioPurpose,
    pub sample_rate: u32,
    pub channels: u16,
    pub frame_ms: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum AudioCloseReason {
    /// The call or the voice message is over.
    Ended,
    /// Another connection attached as the device.
    Replaced,
    /// This connection detached.
    Detached,
}

/// The host closed streams it opened on this device.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct AudioClose {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stream_in: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stream_out: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<AudioCloseReason>,
}

/// The device's system took the audio from a recording; the messenger
/// stops its memo.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct VoiceMemoInterrupted {
    pub session_token: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct VoiceCallArgs {
    pub hash: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct VoiceAnswerArgs {
    pub link_id: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct VoiceSetMicrophoneMutedArgs {
    pub muted: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct VoiceSetTalkArgs {
    pub link_id: String,
    pub serial: u64,
    pub pressed: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct VoiceRestartSpeakerArgs {
    pub speakerphone: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct VoiceMemoStartArgs {
    pub dest_hash: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct VoiceMemoPauseArgs {
    pub session_id: String,
    pub paused: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct VoiceMemoSessionArgs {
    pub session_id: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct SendLxmfVoiceMessageArgs {
    pub dest_hash: String,
    pub staging_token: String,
    #[serde(default)]
    pub delivery_method: Option<String>,
    #[serde(default)]
    pub client_msg_id: Option<String>,
    /// The identity the message was written under; the host refuses it under
    /// any other, so a retried send never leaves from another identity.
    #[serde(default)]
    pub identity_hash: Option<String>,
    /// LXMF FIELD_THREAD hex of an extra conversation; absent for Main.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thread: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct VoiceMemoDecodeDataArgs {
    pub data_base64: String,
    #[serde(default)]
    pub audio_mode: Option<u8>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct VoiceMemoDecodeStoredArgs {
    pub stored_name: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct VoiceMemoPlaybackStartArgs {
    #[serde(default)]
    pub audio_mode: Option<u8>,
    pub data_base64: Option<String>,
    pub stored_name: Option<String>,
    #[serde(default)]
    pub position_ms: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct VoiceMemoPlaybackLeaseArgs {
    pub lease_id: String,
}

/// A finished recording, staged and ready to send.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct VoiceMemoDraftResponse {
    pub audio_mode: u8,
    pub session_id: String,
    pub staging_token: String,
    pub filename: String,
    pub mime: String,
    pub data_base64: String,
    pub size: usize,
    pub duration_ms: u32,
    pub waveform: Vec<u8>,
}

/// Decoded audio ready to play in the window.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct VoiceMemoPlaybackResponse {
    pub mime: String,
    pub data_base64: String,
    pub duration_ms: u32,
    pub waveform: Vec<u8>,
    pub sample_rate_hz: u32,
    pub channels: u8,
}

/// The call service and its latest snapshot.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct VoiceStatus {
    pub enabled: bool,
    pub running: bool,
    pub microphone_muted: bool,
    pub snapshot: Option<CallSnapshot>,
}

/// The call service's latest state, sent with `type: "snapshot"`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(tag = "type", rename = "snapshot")]
pub struct CallSnapshot {
    pub external_busy: bool,
    pub pending_link_count: usize,
    pub audio: Option<CallAudio>,
    pub active_call: Option<ActiveCall>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct CallAudio {
    pub link_id: String,
    pub profile: String,
    pub running: bool,
    pub microphone: bool,
    pub microphone_muted: bool,
    pub speaker: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ActiveCall {
    pub link_id: String,
    pub remote_identity: String,
    pub remote_lxmf_destination: String,
    /// `incoming` or `outgoing`.
    pub role: String,
    pub status: String,
    pub profile: Option<String>,
    pub push_to_talk: bool,
    pub ptt_input_serial: u64,
    pub answered: bool,
    /// Who the call is with, as the host names them: the contact's name, else the
    /// announced name, else the short address. Hide callers is the app's to apply.
    #[serde(default)]
    pub remote_name: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct CallStarted {
    pub ok: bool,
    pub remote_identity: String,
    pub remote_lxmf_destination: String,
    pub profile: String,
    /// The hash the caller passed, which may name a contact rather than an identity.
    pub requested_hash: String,
    pub resolved_identity: String,
    pub hash_was_resolved: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct CallAnswered {
    pub ok: bool,
    #[serde(flatten)]
    pub call: ActiveCall,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct CallHungUp {
    pub ok: bool,
    /// `false` when the call service was not running.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub running: Option<bool>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct MicrophoneState {
    pub ok: bool,
    pub microphone_muted: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct MicrophoneAccess {
    pub granted: bool,
    /// The system asked the user for this answer (API 0.8 addition).
    #[serde(default)]
    pub asked: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct SpeakerRestarted {
    pub ok: bool,
    pub speakerphone: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct VoiceMemoStatus {
    pub audio_mode: u8,
    pub state: String,
    pub duration_ms: u32,
    pub max_duration_ms: u32,
    pub session_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct VoiceMemoCancelled {
    pub ok: bool,
    pub session_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct VoiceMemoMetadata {
    pub duration_ms: u32,
    pub waveform: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct VoicePlaybackStarted {
    pub lease_id: String,
    pub duration_ms: u32,
    pub waveform: Vec<u8>,
    pub position_ms: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct VoicePlaybackStopped {
    pub ok: bool,
    pub released: bool,
    /// Where playback stopped, when native playback reported it.
    pub position_ms: Option<u32>,
    pub lease_id: String,
}

/// A change in the call service: its latest snapshot, or one event.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(untagged)]
pub enum CallUpdate {
    Snapshot(CallSnapshot),
    Event(CallEvent),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum CallEvent {
    /// The call service started or stopped.
    Service {
        enabled: bool,
        running: bool,
    },
    AudioControl {
        microphone_muted: bool,
    },
    Incoming(IncomingCall),
    OutgoingPending {
        remote_identity: String,
        remote_lxmf_destination: String,
    },
    Outgoing {
        link_id: String,
        remote_identity: String,
        remote_lxmf_destination: String,
    },
    OutgoingFailed {
        remote_identity: String,
        remote_lxmf_destination: String,
        message: String,
    },
    Terminated {
        link_id: String,
        reason: Option<String>,
    },
    MicStarted(MediaStream),
    MicStopped(MediaStream),
    SpeakerStarted(MediaStream),
    SpeakerStopped(MediaStream),
    SpeakerFrames {
        link_id: String,
        profile: String,
        frames: usize,
        dropped: usize,
    },
    Audio(AudioState),
    /// The call moved to another codec profile for its link quality.
    ProfileAdaptation {
        link_id: String,
        from: String,
        to: String,
    },
    Error {
        message: String,
    },
}

/// A call ringing on this device.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct IncomingCall {
    pub link_id: String,
    pub remote_identity: String,
    pub remote_lxmf_destination: String,
    /// The caller as the host names them, as `ActiveCall::remote_name`.
    #[serde(default)]
    pub remote_name: Option<String>,
}

/// A microphone or speaker stream started or stopped.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct MediaStream {
    pub link_id: String,
    pub profile: String,
    /// Why it stopped.
    pub reason: Option<String>,
}

/// The call's audio devices: `started`, `restarted`, `recovering` or a failure.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct AudioState {
    pub state: String,
    pub link_id: String,
    pub profile: String,
    pub running: bool,
    pub microphone: bool,
    pub microphone_muted: bool,
    pub speaker: bool,
    /// Set when the speaker was restarted on a new route.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub speakerphone: Option<bool>,
    pub warnings: Vec<String>,
}

/// A voice message recording's progress; `level` is the input peak, 0 to 255.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct RecordingProgress {
    pub state: String,
    pub duration_ms: u32,
    pub level: u8,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    pub max_duration_ms: u32,
    pub session_id: String,
}

/// Native voice message playback: `playing`, `ended` or `error`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct PlaybackProgress {
    pub lease_id: String,
    pub state: String,
    pub position_ms: u32,
    pub duration_ms: u32,
}

/// One call of the active identity.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct CallRecord {
    pub id: i64,
    /// The other side's LXMF address.
    pub peer: String,
    /// Their name as this identity knows it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    pub direction: CallDirection,
    pub outcome: CallOutcome,
    /// Unix seconds it began ringing or dialling.
    pub started_at: f64,
    /// Talk time; 0 unless answered.
    pub duration_secs: u64,
    /// A missed call the messenger has shown.
    pub seen: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum CallDirection {
    Incoming,
    Outgoing,
}

/// `missed` and `declined` are incoming; `no_answer` and `failed` outgoing.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum CallOutcome {
    Answered,
    Missed,
    Declined,
    NoAnswer,
    Failed,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct CallHistory {
    pub calls: Vec<CallRecord>,
    pub missed_unseen: u32,
}

/// Missed calls not seen yet, for the Calls badge.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct CallLogSummary {
    pub missed_unseen: u32,
}
