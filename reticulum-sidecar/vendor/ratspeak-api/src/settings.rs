//! App preferences the host stores once for every app on this device.

use serde::{Deserialize, Serialize};

crate::commands! {
    GetAppSettings = "api_app_settings" {} -> AppSettings;
    GetNotificationSettings = "api_notification_settings" {} -> NotificationSettings;
    SetAppearance = "set_appearance" { family: String, mode: String } -> Appearance;
    SetTextScale = "set_text_scale" { percent: u16 } -> TextScale;
    /// The messenger's background behind direct conversations: `none`, `polka`, `radio` or `ratspeak`.
    SetConversationBackground = "set_conversation_background" {
        background: String,
    } -> ConversationBackground;
    SetHapticsEnabled = "set_haptics_enabled" { enabled: bool } -> Haptics;
    SetDesktopNotifications = "set_desktop_notifications" { enabled: bool } -> Toggled;
    /// What message alerts show, stored for the messenger, which applies it.
    /// Calls always name the caller.
    SetNotificationPreview = "set_notification_preview" {
        preview: NotificationPreview,
    } -> NotificationSettings;
    /// Call alerts name no caller, in every app (moved from Ratspeak's own
    /// preferences).
    SetHideCallers = "set_hide_callers" { enabled: bool } -> NotificationSettings;
    /// On iPhone and iPad, whether iOS lets Ratspeak Core post alerts, as Ratspeak Core
    /// reads it; Ratspeak Core's.
    SetCoreAlertsAllowed = "set_core_alerts_allowed" { allowed: bool } -> NotificationSettings;
    SetHideKnownSpamPeers = "set_hide_known_spam_peers" { enabled: bool } -> Toggled;
    /// Shows the manual paper message entry; paper commands always work.
    SetPaperMessagesEnabled = "set_paper_messages_enabled" { enabled: bool } -> Toggled;
    /// Refuse incoming messages and attachments over 1 MB.
    SetKeepTrying = "set_lxmf_keep_trying" { enabled: bool } -> KeepTrying;
    SetIncomingLimit = "set_lxmf_limit_1mb" { enabled: bool } -> IncomingLimit;
    SetPeersSort = "set_peers_sort" { sort: String } -> PeersSort;
    AcceptPublicChannelConsent = "accept_public_channel_consent" {
        version: u16,
        adult_confirmed: bool,
        independent_hubs_understood: bool,
        policies_accepted: bool,
    } -> PublicChannelConsent;
    /// Seconds between automatic announces: 0 for off, otherwise 15 minutes to 48 hours.
    SetAutoAnnounce = "set_auto_announce" { interval: u64 } -> AutoAnnounce;
    /// Seconds before a protected identity locks again: 0 for never, otherwise one minute to a day.
    SetHardwareLockTimeout = "set_hardware_lock_timeout" { seconds: u64 } -> LockTimeout;
    SetDeveloperMode = "set_developer_mode" { enabled: bool } -> DeveloperMode;
    /// Tell peers this node runs Ratspeak in its announces.
    SetAnnounceRatspeakUsage = "set_announce_ratspeak_usage" { enabled: bool } -> Toggled;
    SetAndroidBleRNodeAutoResume = "set_android_ble_rnode_auto_resume" {
        enabled: bool,
    } -> BleRNodeAutoResume;
    /// Mask identities in Activity even in trace captures.
    SetActivityIdentityProtection = "set_activity_identity_protection" { enabled: bool } -> Toggled;
    /// Whether this iPhone's key has a copy in iCloud Keychain.
    GetKeySync = "api_key_sync" {} -> KeySync;
    /// Keep that copy, or delete every one of this profile's.
    SetKeySync = "set_key_sync" { enabled: bool } -> KeySync;
    /// `auto`, `on` or `off`.
    SetWindowDecorations = "set_window_decorations_setting" { mode: String } -> WindowDecorations;
    /// Hosts whose links open without a warning, oldest first.
    GetTrustedLinkHosts = "api_trusted_link_hosts" {} -> TrustedLinkHosts;
    /// Adds a host, or makes it the newest; the oldest leave past 200.
    TrustLinkHost = "trust_link_host" { host: String } -> TrustedLinkHosts;
    UntrustLinkHost = "untrust_link_host" { host: String } -> TrustedLinkHosts;
    ClearTrustedLinkHosts = "clear_trusted_link_hosts" {} -> TrustedLinkHosts;
    /// One of the small UI memories in [`AppSettings`], by its name: booleans,
    /// `update_last_checked` in Unix seconds, `network_ways_collapsed` a list of
    /// way ids. Anything else is refused.
    SetUiState = "set_ui_state" { key: String, value: serde_json::Value } -> crate::Ack;
}

/// `enabled` is absent where iCloud Keychain does not keep the key: anywhere
/// but iPhone and iPad.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct KeySync {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub enabled: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct AppSettings {
    /// Seconds between automatic announces; 0 is off.
    pub auto_announce_interval: u64,
    pub announce_ratspeak_usage: bool,
    pub android_ble_rnode_auto_resume: bool,
    pub peers_sort: String,
    /// Seconds before a hardware identity locks again; 0 is never.
    pub hardware_session_timeout: u64,
    pub developer_mode: bool,
    pub window_decorations: String,
    pub channel_hosting_enabled: bool,
    pub activity_identity_protection: bool,
    pub hide_known_spam_peers: bool,
    pub paper_messages_enabled: bool,
    pub text_scale_percent: u16,
    pub theme_family: String,
    pub theme_mode: String,
    /// `none`, `polka`, `radio` or `ratspeak`; a value this client does not know reads as `none`.
    #[serde(default = "default_conversation_background")]
    pub conversation_background: String,
    pub lxmf_limit_1mb: bool,
    #[serde(default = "default_keep_trying")]
    pub lxmf_keep_trying: bool,
    /// 0 until the current notice is accepted.
    pub public_channel_consent_version: u16,
    pub public_channel_consent_required_version: u16,
    pub haptics_enabled: bool,
    /// UI memory, set with `set_ui_state`.
    #[serde(default)]
    pub activity_tab_seen: bool,
    #[serde(default)]
    pub network_map_collapsed: bool,
    /// Network ways folded shut: `tcp`, `ble`, `local`, `lora`, `host`, `discovered`.
    #[serde(default)]
    pub network_ways_collapsed: Vec<String>,
    #[serde(default)]
    pub network_connected_once: bool,
    /// Unix seconds.
    #[serde(default)]
    pub update_last_checked: u64,
    /// The composer shows a Title line.
    #[serde(default)]
    pub message_titles: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct NotificationSettings {
    pub enabled: bool,
    pub ios_stubbed: bool,
    #[serde(default)]
    pub preview: NotificationPreview,
    #[serde(default)]
    pub hide_callers: bool,
    /// iPhone and iPad: whether Ratspeak Core may post alerts, once it has
    /// said; none elsewhere.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub core_alerts: Option<bool>,
}

/// How much of a message an alert shows, the same on every platform.
/// Neither, the default, counts new messages in one alert; Name
/// only counts them per conversation under the sender's name; Name and
/// message shows the sender and the text.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum NotificationPreview {
    NameAndMessage,
    NameOnly,
    #[default]
    Neither,
}

impl NotificationPreview {
    /// As stored in settings.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::NameAndMessage => "name_and_message",
            Self::NameOnly => "name_only",
            Self::Neither => "neither",
        }
    }

    pub fn from_setting(value: &str) -> Self {
        match value {
            "name_and_message" => Self::NameAndMessage,
            "name_only" => Self::NameOnly,
            // Unset: a person who never chose keeps the most private.
            _ => Self::Neither,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct Appearance {
    pub theme_family: String,
    pub theme_mode: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct TextScale {
    pub percent: u16,
}

pub const DEFAULT_CONVERSATION_BACKGROUND: &str = "none";

fn default_conversation_background() -> String {
    DEFAULT_CONVERSATION_BACKGROUND.to_string()
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ConversationBackground {
    pub background: String,
}

/// Lowercase DNS names, a leading `www.` folded into the bare host.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct TrustedLinkHosts {
    pub hosts: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct Haptics {
    pub haptics_enabled: bool,
}

/// A switch's new state.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct Toggled {
    pub enabled: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct IncomingLimit {
    pub lxmf_limit_1mb: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct PeersSort {
    pub sort: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct PublicChannelConsent {
    pub public_channel_consent_version: u16,
    pub public_channel_consent_required_version: u16,
}

/// Settings that changed, under their [`AppSettings`] names; the rest are absent.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct AppSettingsPatch {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auto_announce_interval: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub announce_ratspeak_usage: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub android_ble_rnode_auto_resume: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub peers_sort: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hardware_session_timeout: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub developer_mode: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub window_decorations: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub channel_hosting_enabled: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub activity_identity_protection: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hide_known_spam_peers: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub paper_messages_enabled: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text_scale_percent: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub theme_family: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub theme_mode: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub conversation_background: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lxmf_limit_1mb: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lxmf_keep_trying: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub public_channel_consent_version: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub public_channel_consent_required_version: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub haptics_enabled: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trusted_link_hosts: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub activity_tab_seen: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub network_map_collapsed: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub network_ways_collapsed: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub network_connected_once: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub update_last_checked: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message_titles: Option<bool>,
}

impl From<&Appearance> for AppSettingsPatch {
    fn from(appearance: &Appearance) -> Self {
        Self {
            theme_family: Some(appearance.theme_family.clone()),
            theme_mode: Some(appearance.theme_mode.clone()),
            ..Self::default()
        }
    }
}

impl From<&ConversationBackground> for AppSettingsPatch {
    fn from(background: &ConversationBackground) -> Self {
        Self {
            conversation_background: Some(background.background.clone()),
            ..Self::default()
        }
    }
}

impl From<&Haptics> for AppSettingsPatch {
    fn from(haptics: &Haptics) -> Self {
        Self {
            haptics_enabled: Some(haptics.haptics_enabled),
            ..Self::default()
        }
    }
}

impl From<&IncomingLimit> for AppSettingsPatch {
    fn from(limit: &IncomingLimit) -> Self {
        Self {
            lxmf_limit_1mb: Some(limit.lxmf_limit_1mb),
            ..Self::default()
        }
    }
}

impl From<&PublicChannelConsent> for AppSettingsPatch {
    fn from(consent: &PublicChannelConsent) -> Self {
        Self {
            public_channel_consent_version: Some(consent.public_channel_consent_version),
            public_channel_consent_required_version: Some(
                consent.public_channel_consent_required_version,
            ),
            ..Self::default()
        }
    }
}

/// Seconds between automatic announces; 0 is off.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct AutoAnnounce {
    pub interval: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct LockTimeout {
    pub hardware_session_timeout: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct DeveloperMode {
    pub developer_mode: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct BleRNodeAutoResume {
    pub android_ble_rnode_auto_resume: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct WindowDecorations {
    pub window_decorations: String,
}

#[cfg(test)]
mod tests {
    use super::NotificationPreview;

    #[test]
    fn previews_read_back_what_was_stored() {
        for preview in [
            NotificationPreview::NameAndMessage,
            NotificationPreview::NameOnly,
            NotificationPreview::Neither,
        ] {
            assert_eq!(NotificationPreview::from_setting(preview.as_str()), preview);
        }
        // Unset, the default is the most private; a choice stays.
        for unset in ["", "garbage"] {
            assert_eq!(
                NotificationPreview::from_setting(unset),
                NotificationPreview::Neither
            );
        }
        assert_eq!(NotificationPreview::default(), NotificationPreview::Neither);
    }

    #[test]
    fn an_older_hosts_settings_read_as_no_conversation_background() {
        let settings = serde_json::json!({
            "auto_announce_interval": 0, "announce_ratspeak_usage": false,
            "android_ble_rnode_auto_resume": false, "peers_sort": "last_seen",
            "hardware_session_timeout": 0, "developer_mode": false, "window_decorations": "auto",
            "channel_hosting_enabled": false, "activity_identity_protection": true,
            "hide_known_spam_peers": true, "paper_messages_enabled": false, "text_scale_percent": 100,
            "theme_family": "nord", "theme_mode": "auto", "lxmf_limit_1mb": true,
            "public_channel_consent_version": 0, "public_channel_consent_required_version": 1,
            "haptics_enabled": false,
        });
        let read: super::AppSettings = serde_json::from_value(settings).unwrap();
        assert_eq!(read.conversation_background, "none");
        let patch = super::AppSettingsPatch::from(&super::ConversationBackground {
            background: "radio".into(),
        });
        assert_eq!(
            serde_json::to_value(patch).unwrap(),
            serde_json::json!({ "conversation_background": "radio" })
        );
    }
}

fn default_keep_trying() -> bool {
    true
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct KeepTrying {
    pub lxmf_keep_trying: bool,
}
