//! The host itself: its version, startup, whether an app is in view, and
//! routes one app asks another to open.

use serde::{Deserialize, Serialize};

use crate::identity::LockKind;
use crate::network::{AnnouncesCleared, PathsCleared};
use crate::{Ack, Notice, Secret};

/// Local storage diagnostics, with details the owner can copy for support.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct StorageError {
    pub message: String,
    pub operation: String,
    pub details: String,
}

crate::commands! {
    GetVersion = "api_version" {} -> HostVersion;
    GetNetworkMigrationStatus = "get_network_migration_status" {} -> Option<NetworkMigration>;
    RetryNetworkMigration = "retry_network_migration" {} -> Ack;
    SkipNetworkMigration = "skip_network_migration" { confirmed: bool } -> Ack;
    GetStartupProgress = "api_startup_progress" {} -> StartupProgress;
    /// Clients connected over IPC report visibility through the link instead.
    SetForeground = "api_set_foreground" { args: SetForegroundArgs } -> ForegroundState;

    GetSetupStatus = "api_setup_status" {} -> SetupStatus;
    /// Create the first identity; a later call renames it.
    CompleteSetup = "api_setup_complete" { args: SetupCompleteArgs } -> SetupOutcome;
    /// Create the first identity from Ratspeak's welcome; a blank name gets its
    /// Verb Animal default. The reply never carries the recovery phrase;
    /// Ratspeak Core reveals it.
    CreateFirstIdentity = "api_setup_create" { display_name: String } -> SetupCreated;
    RestartAfterSetup = "api_setup_restart" {} -> Notice;
    /// The "Ratspeak is now two apps" notice was shown; `host_info`'s
    /// `adoption.notice` is false from now on, in every app.
    SeeAdoptionNotice = "api_adoption_notice_seen" {} -> Ack;
    ClearPaths = "api_clear_paths" {} -> PathsCleared;
    ClearAnnounces = "api_clear_announces" {} -> AnnouncesCleared;
    /// The active identity's messages.
    ClearMessages = "api_clear_messages" {} -> ();
    /// The active identity's contacts and blocks.
    ClearContacts = "api_clear_contacts" {} -> ();
    ResetDatabase = "api_reset_database" {} -> ();
    FactoryReset = "api_factory_reset" {} -> Notice;
    /// Ratspeak Core's diagnostic log: a private file on this device,
    /// without message content, written only while it is on.
    GetDiagnosticLog = "api_diagnostic_log" {} -> DiagnosticLog;
    SetDiagnosticLog = "set_diagnostic_log" { enabled: bool } -> DiagnosticLog;
    /// The end of the diagnostic log, at most 256 KiB, from a line start.
    GetDiagnosticLogTail = "api_diagnostic_log_tail" {} -> DiagnosticLogTail;
    /// For one bug report: the end of each Ratspeak process's log on this
    /// device (the host, Ratspeak Core, Ratspeak, the terminal apps), at most
    /// 256 KiB each, from a line start.
    GetDiagnosticBundle = "api_diagnostic_bundle" {} -> DiagnosticBundle;
    /// Ask the other app to open a place; it arrives there as `app_route`.
    RequestAppRoute = "request_app_route" { args: AppRouteArgs } -> AppRouteDelivered;
    /// Ask Ratspeak Core to post this app's alerts while the app cannot
    /// (iPhone and iPad), replacing what it registered before. Bound to the
    /// caller's kind and kept across restarts; hosts with nowhere to post
    /// keep it too. `app_name` titles the alerts, as the text rules allow.
    RegisterClientAlerts = "register_client_alerts" {
        message: Option<MessageAlert>,
        call: Option<CallAlert>,
        app_name: Option<String>,
        channel: Option<CountedAlert>,
        game: Option<CountedAlert>,
    } -> Ack;
    /// Stop posting for this app and withdraw what was posted. Ratspeak Core
    /// may name another `app`, such as a Ratspeak it found deleted.
    UnregisterClientAlerts = "unregister_client_alerts" { app: Option<String> } -> Ack;
    /// Every app's registration; Ratspeak Core's.
    GetClientAlerts = "api_client_alerts" {} -> ClientAlerts;
    /// An action on a posted alert; Ratspeak Core's. Decline rejects the
    /// call only while it still rings. `seen`: the person tapped the alert or
    /// swiped it away, so a counted message alert goes and its count starts
    /// over.
    ClientAlertAction = "client_alert_action" {
        alert_id: String,
        decline: bool,
        seen: Option<bool>,
    } -> ClientAlertOutcome;
}

/// A message alert. `text` shows as written and takes no placeholders, so an
/// alert never says who wrote or what. `tap` is the app's own link (a custom
/// scheme, at most 512 bytes), which may name `{source}` and `{thread}`.
///
/// With `plural` (which may name `{count}`), messages are counted since the
/// person last saw them, `text` for one and `plural` for more, until the
/// person taps the alert or swipes it away or the app comes on screen or
/// attaches. `preview` is the app's Previews level, and only it lets Ratspeak
/// Core name the sender or show the text: `neither` (or none) is one alert
/// across conversations, titled with the app's name, whose tap opens the
/// newest message's conversation, or `tap_many` (no placeholders) once more
/// than one conversation is in the count; `name_only` is one counted alert
/// per conversation, titled `title` (which may name `{name}`, the sender and
/// any side conversation); `name_and_message` is one per conversation,
/// titled so, whose text is the message's. Without `plural`, each
/// conversation has its own alert with `text`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct MessageAlert {
    pub text: String,
    pub tap: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plural: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tap_many: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview: Option<crate::settings::NotificationPreview>,
}

/// A call alert. `text` may name the caller as `{name}`; `hint`, when set, is
/// a second line under it and takes no placeholders. `tap` opens the ringing
/// call and `answer`, when set, answers it; both may name `{call}`,
/// `{source}` and `{name}`, the caller's name percent-encoded (at most 64
/// characters, empty when the host has none). `decline` offers Decline. `sound` is a sound file Ratspeak
/// Network bundles or keeps for the app (`.caf`, `.aiff` or `.wav`), else the
/// default sound; it plays once, and the alert stays silent until the call
/// stops ringing. `missed`, when set, replaces the alert of a call that rang
/// out unanswered and undeclined.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct CallAlert {
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hint: Option<String>,
    pub tap: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub answer: Option<String>,
    #[serde(default)]
    pub decline: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sound: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub missed: Option<MissedCallAlert>,
}

/// A channel's or a game's alert, counted as a message alert with `plural`
/// is: `text` for one and `plural` (which may name `{count}`) for more,
/// until the person taps or swipes it away or the app comes on screen or
/// attaches. A room alerts on an @-mention of the person, or for every post
/// once they turn on Notify for all messages; a game for every action that
/// applied. `preview` is the app's Previews level: `neither` (or none) is
/// one alert across rooms (or games) titled with the app's name, whose tap
/// opens the newest, or `tap_many` (no placeholders) once more than one is
/// in the count; `name_only` is one counted alert per room (or game) titled
/// `title`; `name_and_message` is the same, a room's text the post's.
///
/// For a channel, `tap` and `tap_many` may name `{hub}` and `{room}` (the
/// room's name as UTF-8 hex), and `title` and `mention` (a mention's title)
/// `{name}`, who posted, and `{room}`. For a game, `tap` may name
/// `{session}`, and `title` and `mention` (a challenge's title) `{name}`
/// and `{game}`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct CountedAlert {
    pub text: String,
    pub plural: String,
    pub tap: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tap_many: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mention: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview: Option<crate::settings::NotificationPreview>,
}

/// A missed call's alert, shown as a message alert is: `text` takes no
/// placeholders, and `tap` may name `{call}` and `{source}`. `title`, when
/// set, titles it in place of the app's name and may name the caller as
/// `{name}`; a caller the host cannot name leaves the app's name.
/// `call_back` and `message`, when set, are its two actions' links, which
/// may name `{source}`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct MissedCallAlert {
    pub text: String,
    pub tap: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub call_back: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ClientAlerts {
    pub apps: Vec<ClientAlertApp>,
}

/// What one app registered; `app` is its kind as `app_route` names it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ClientAlertApp {
    pub app: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub app_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<MessageAlert>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub call: Option<CallAlert>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub channel: Option<CountedAlert>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub game: Option<CountedAlert>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ClientAlertOutcome {
    /// The call still rang and was rejected.
    pub declined: bool,
}

/// `app` is `messenger` or `network_app`; `route` is a short `[a-z_]+` token
/// each app defines, `arg` what it opens, such as a conversation's hash.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct AppRouteArgs {
    pub app: String,
    pub route: String,
    #[serde(default)]
    pub arg: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct AppRouteDelivered {
    /// An app of that kind was attached when the route was sent.
    pub delivered: bool,
}

/// A route for the app named by `app`; only clients of that kind (and the CLI)
/// receive it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct AppRoute {
    pub app: String,
    pub route: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub arg: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct DiagnosticLog {
    pub enabled: bool,
    /// False where the host keeps no log file.
    pub available: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct DiagnosticLogTail {
    pub text: String,
}

/// Each process's log, the host's first.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct DiagnosticBundle {
    pub parts: Vec<DiagnosticLogPart>,
}

/// `process` is its log folder's name: `host`, `network`, `messenger`, `tui`
/// or `core-tui`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct DiagnosticLogPart {
    pub process: String,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct HostVersion {
    pub name: String,
    pub version: String,
    #[serde(default)]
    pub reticulum: String,
    #[serde(default)]
    pub lxmf: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct StartupProgress {
    pub stage: String,
    /// The identity waiting for its passcode or PIN.
    pub hw_locked: Option<String>,
    pub hw_locked_kind: Option<LockKind>,
    /// Set when the data folder may not survive a restart or crash.
    pub storage_warning: Option<String>,
    /// Set when the data folder's drive cannot lock the profile to one host.
    #[serde(default)]
    pub profile_lock_warning: Option<String>,
    /// Set for one host run after `RATSPEAK_RNS_CONFIG_DIR`'s interfaces were
    /// copied into each identity.
    #[serde(default)]
    pub rns_config_notice: Option<String>,
    /// The presence announce's stamp.
    #[serde(default = "idle_stamp")]
    pub stamp: crate::network::AnnounceStampStatus,
}

fn idle_stamp() -> crate::network::AnnounceStampStatus {
    crate::network::AnnounceStampStatus {
        state: crate::network::AnnounceStampState::Idle,
        elapsed_ms: 0,
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct SetForegroundArgs {
    #[serde(default)]
    pub foreground: Option<bool>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ForegroundState {
    pub foreground: bool,
}

/// The host's lifecycle: `starting`, `ready`, `stopping`, `stopped` or `error`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct SystemStatus {
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct SetupStatus {
    pub needs_setup: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct SetupCompleteArgs {
    #[serde(default)]
    pub display_name: Option<String>,
}

/// Setup's result; a failure to create the identity is an outcome.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct SetupOutcome {
    pub ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(flatten)]
    pub identity: Option<SetupIdentity>,
}

/// `api_setup_create`'s result; a failure to create the identity is an outcome.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct SetupCreated {
    pub ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(flatten)]
    pub identity: Option<CreatedIdentity>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct CreatedIdentity {
    pub identity_hash: String,
    pub lxmf_hash: String,
    pub display_name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct SetupIdentity {
    pub identity_hash: String,
    pub lxmf_hash: String,
    pub display_name: String,
    /// The recovery phrase, only from the call that created the identity.
    pub mnemonic: Option<Secret>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct NetworkMigration {
    pub state: String,
    pub phase: String,
    pub done: usize,
    pub total: usize,
    pub fraction: f64,
    pub elapsed_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<NetworkMigrationError>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct NetworkMigrationError {
    pub code: String,
    pub detail: String,
    pub can_skip: bool,
}
