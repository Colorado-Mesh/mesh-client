//! Every event the host emits: its name and its payload. The host emits only
//! through these types, so a payload cannot drift from what clients decode.
//! `host_clients` belongs to the IPC protocol and is defined there.

use crate::{
    Event, activity, app_lock, attention, bridge, channel_hub, channels, contacts, games, identity,
    interfaces, messaging, network, rsnode, settings, system, voice,
};

/// Declares events as `Name = "event_name" => Payload;`.
macro_rules! events {
    ($($(#[$meta:meta])* $name:ident = $wire:literal => $payload:ty;)*) => {
        $(
            $(#[$meta])*
            #[derive(Debug)]
            pub enum $name {}

            impl Event for $name {
                const NAME: &'static str = $wire;
                type Payload = $payload;
            }
        )*

        /// Every event's name.
        pub const NAMES: &[&str] = &[$($wire),*];

        /// Calls `visitor` once for every event.
        pub fn visit_all(visitor: &mut impl Visitor) {
            $(visitor.visit::<$name>();)*
        }
    };
}

/// Sees every event in the catalogue; see [`visit_all`].
pub trait Visitor {
    fn visit<E: Event>(&mut self);
}

/// Events after which a client re-reads the host's identity state. A locked app holds most of
/// them back, so an unlock counts as one.
pub const IDENTITY_CHANGES: &[&str] = &[
    AppLockChanged::NAME,
    IdentitySwitching::NAME,
    IdentitySwitched::NAME,
    IdentitySwitchFailed::NAME,
    IdentityReset::NAME,
    LxmfIdentity::NAME,
    HardwareLocked::NAME,
    SystemStatus::NAME,
];

events! {
    /// A message arrived.
    LxmfMessage = "lxmf_message" => messaging::InboundMessage;
    LxmfStep = "lxmf_step" => messaging::MessageStep;
    LxmfDeliveryProgress = "lxmf_delivery_progress" => messaging::DeliveryProgress;
    ConversationsUpdate = "conversations_update" => Vec<messaging::ConversationSummary>;
    ConversationDeleted = "conversation_deleted" => messaging::RemovedConversation;
    ConversationHidden = "conversation_hidden" => messaging::RemovedConversation;
    ConversationMuted = "conversation_muted" => messaging::ConversationMuted;
    MessagesDeleted = "messages_deleted" => messaging::DeletedMessageIds;
    /// A bulk delete committed; sent before the lists it re-sends.
    IdentityDataCleared = "identity_data_cleared" => messaging::IdentityDataCleared;
    ReactionUpdate = "reaction_update" => messaging::ReactionUpdate;
    UnreadTotal = "unread_total" => messaging::UnreadCount;
    AttachmentMemoryPressure = "attachment_memory_pressure" => messaging::MemoryPressure;

    ContactsUpdate = "contacts_update" => Vec<contacts::Contact>;
    /// A step of an rsNode firmware update.
    RsnodeUpdateProgress = "rsnode_update_progress" => rsnode::RsnodeUpdateProgress;
    ContactAdded = "contact_added" => contacts::ContactAdded;
    ContactBlocked = "contact_blocked" => contacts::ContactBlocked;
    ContactUnblocked = "contact_unblocked" => contacts::ContactUnblocked;
    PeersUpdated = "peers_updated" => contacts::PeersUpdate;
    PeerRemoved = "peer_removed" => contacts::PeerRemoved;
    /// Peers a prune removed, one event per batch.
    PeersRemoved = "peers_removed" => contacts::PeersRemoved;

    /// One contact's sessions.
    ActiveGames = "active_games" => games::ActiveGames;
    AllGameSessions = "all_game_sessions" => Vec<games::GameSession>;
    GameActionReceived = "game_action_received" => games::GameActionReceived;
    /// An action this device sent, as `send_game_action` reports it.
    GameActionResult = "game_action_result" => games::GameActionResult;
    GameProtocolError = "game_protocol_error" => games::GameProtocolError;
    GameSessionDeleted = "game_session_deleted" => games::DeletedGameSession;

    ChannelsSnapshot = "channels_snapshot" => channels::ChannelsSnapshot;
    ChannelsUnread = "channels_unread" => channels::ChannelUnreadSummary;
    ChannelHubSnapshot = "channel_hub_snapshot" => channel_hub::ChannelHubSnapshot;

    VoiceCallUpdate = "voice_call_update" => voice::CallUpdate;
    /// Also sent as a `voice_call_update` of type `incoming`.
    VoiceIncomingCall = "voice_incoming_call" => voice::IncomingCall;
    /// The call log changed: a call ended or missed calls were seen.
    CallLogChanged = "call_log_changed" => voice::CallLogSummary;
    VoiceMemoRecording = "voice_memo_recording" => voice::RecordingProgress;
    VoiceMemoPlayback = "voice_memo_playback" => voice::PlaybackProgress;
    VoiceMemoInterrupted = "voice_memo_interrupted" => voice::VoiceMemoInterrupted;
    /// Streams opened on the attached audio device; sent to its connection
    /// only, never through the event stream.
    AudioOpen = "audio_open" => voice::AudioOpen;
    AudioClose = "audio_close" => voice::AudioClose;

    IdentitySwitching = "identity_switching" => identity::IdentitySwitching;
    IdentitySwitched = "identity_switched" => identity::IdentitySwitched;
    /// Every switch that began ends with this or `identity_switched`.
    IdentitySwitchFailed = "identity_switch_failed" => identity::IdentitySwitchFailed;
    IdentityReset = "identity_reset" => identity::IdentityReset;
    LxmfIdentity = "lxmf_identity" => identity::LxmfIdentity;
    HardwareLocked = "hardware_locked" => identity::HardwareLocked;
    /// The app locked or opened, or its passcode came or went.
    AppLockChanged = "app_lock_changed" => app_lock::AppLockChanged;
    IdentityPruneCompleted = "identity_prune_completed" => identity::IdentityPruneCompleted;
    IdentityError = "identity_error" => identity::IdentityError;
    /// An identity Ratspeak handed over, as `import_handover` takes it; the
    /// network app's.
    HandoverProgress = "handover_progress" => identity::HandoverProgress;
    /// Android: the host cannot open the messenger's draft store itself.
    SharedDraftsForgotten = "shared_drafts_forgotten" => identity::SharedDraftsForgotten;

    AppSettingsUpdated = "app_settings_updated" => settings::AppSettingsPatch;
    DesktopNotificationsUpdated = "desktop_notifications_updated" => settings::Toggled;
    /// Previews, Hide callers or Ratspeak Core's alert grant changed, so an
    /// app that registered its alerts with Ratspeak Core registers them again.
    NotificationPreviewUpdated = "notification_preview_updated" => settings::NotificationSettings;
    /// Ratspeak Core's Diagnostic log switch, which every Ratspeak process on
    /// this device follows with its own log.
    DiagnosticLogUpdated = "diagnostic_log_updated" => system::DiagnosticLog;
    AutoAnnounceUpdated = "auto_announce_updated" => settings::AutoAnnounce;

    SystemStatus = "system_status" => system::SystemStatus;
    NetworkMigration = "network-migration" => system::NetworkMigration;
    StorageError = "storage_error" => system::StorageError;
    /// Something new for the active identity that an app may alert on; the
    /// host alerts no one itself. Delivered live only.
    Attention = "attention" => attention::Attention;
    /// One app asks another to open a place (`request_app_route`); delivered
    /// live only, to clients of the named kind.
    AppRoute = "app_route" => system::AppRoute;
    /// What the apps registered for Ratspeak Core to post changed; the
    /// network app's.
    ClientAlertsChanged = "client_alerts_changed" => system::ClientAlerts;
    /// Your devices or Share this device changed; the network app's.
    BridgeChanged = "bridge_changed" => bridge::BridgeStatus;
    /// A phone wants to pair with this device; the network app's, live only.
    BridgePairRequest = "bridge_pair_request" => bridge::BridgePairRequest;

    PropagationUpdate = "propagation_update" => network::PropagationStatus;
    PropagationSyncResult = "propagation_sync_result" => network::SyncOutcome;
    PropagationRefreshStarted = "propagation_refresh_started" => network::RefreshStarted;
    AnnounceReceived = "announce_received" => network::AnnounceReceived;
    AnnouncesCleared = "announces_cleared" => network::AnnouncesCleared;
    PathsCleared = "paths_cleared" => network::PathsCleared;
    BlackholeUpdate = "blackhole_update" => network::BlackholeUpdate;
    BlackholePromoted = "blackhole_promoted" => network::BlackholePromoted;
    NetworkOwnership = "network_ownership" => network::OwnershipSnapshot;
    NodeOperationStatus = "node_operation_status" => network::NodeOperationStatus;
    StatsUpdate = "stats_update" => network::StatsSnapshot;
    /// Sent when it changes; the messenger's view of the network.
    NetworkReach = "network_reach" => network::NetworkReach;
    /// `api_network_status`'s answer, on change, at most once a second; a
    /// change in `reach_count` alone at most every 10 s.
    NetworkStatus = "network_status" => network::NetworkStatus;
    /// The path index changed; delivered live only, to a kind of app while
    /// one of its windows is visible (the CLI always).
    PathIndexDelta = "path_index_delta" => network::PathIndexDelta;
    AnnounceStamp = "announce_stamp" => network::AnnounceStampStatus;
    AnnounceSent = "announce_sent" => network::AnnounceSent;

    HubInterfacesUpdate = "hub_interfaces_update" => interfaces::HubInterfaces;
    TransportModeUpdated = "transport_mode_updated" => interfaces::TransportState;
    MobileHardwareState = "mobile_hardware_state" => interfaces::HardwareState;
    AndroidUsbPermission = "android_usb_permission" => interfaces::AndroidUsbPermission;
    AndroidUsbSelectorPermission = "android_usb_selector_permission" => interfaces::AndroidUsbSelectorPermission;
    BleConnectProgress = "ble_connect_progress" => interfaces::BleConnectProgress;
    AutoUnavailable = "auto_unavailable" => interfaces::AutoUnavailable;
    AutoCarrierState = "auto_carrier_state" => interfaces::AutoCarrier;
    /// The Bluetooth peer mesh was switched on or off.
    BlePeerStatusUpdate = "ble_peer_status_update" => interfaces::BlePeerSwitch;
    BlePeerStatusChanged = "ble_peer_status_changed" => interfaces::BlePeerStatus;
    BlePeerDiscovered = "ble_peer_discovered" => interfaces::BlePeerDiscovered;
    BlePeerConnected = "ble_peer_connected" => interfaces::BlePeerConnected;
    BlePeerDisconnected = "ble_peer_disconnected" => interfaces::BlePeerDisconnected;
    BlePeerIdentityResolved = "ble_peer_identity_resolved" => interfaces::BlePeerIdentityResolved;
    BlePeerRssi = "ble_peer_rssi" => interfaces::BlePeerRssi;
    BlePeerPeripheralUnavailable = "ble_peer_peripheral_unavailable" => interfaces::BlePeripheralUnavailable;
    BleRNodePasskeyPrompt = "ble_rnode_passkey_prompt" => interfaces::BleRNodePasskeyPrompt;
    BleRNodePairingFinished = "ble_rnode_pairing_finished" => interfaces::BleRNodePairingFinished;
    BleRNodePinRequest = "ble_rnode_pin_request" => interfaces::BleRNodePinRequest;

    /// New Activity records; delivered live only, and replayed by `activity_replay`.
    ActivityBatchV1 = "activity_batch_v1" => activity::ActivityBatch;
    /// The Activity recorder's state; delivered live only.
    ActivityStatusV1 = "activity_status_v1" => activity::ActivityStatus;
    ActivityBoundaryV1 = "activity_boundary_v1" => activity::ActivityBoundary;
}

#[cfg(test)]
mod tests {
    use std::collections::{BTreeMap, BTreeSet};
    use std::fmt::Debug;

    use serde_json::{Value, json};

    use super::*;
    use crate::messaging::{MessageStep, StopReport};
    use crate::voice::{CallEvent, CallSnapshot, CallUpdate, IncomingCall};

    /// `payload` encodes as `wire`, and `wire` decodes back to it.
    fn pins<E: Event>(payload: E::Payload, wire: Value)
    where
        E::Payload: PartialEq + Debug,
    {
        assert_eq!(serde_json::to_value(&payload).unwrap(), wire, "{}", E::NAME);
        assert_eq!(serde_json::from_value::<E::Payload>(wire).unwrap(), payload);
    }

    #[test]
    fn call_updates_are_told_apart_by_type() {
        pins::<VoiceCallUpdate>(
            CallUpdate::Snapshot(CallSnapshot {
                external_busy: false,
                pending_link_count: 0,
                audio: None,
                active_call: None,
            }),
            json!({
                "type": "snapshot", "external_busy": false, "pending_link_count": 0,
                "audio": null, "active_call": null,
            }),
        );
        pins::<VoiceCallUpdate>(
            CallUpdate::Event(CallEvent::Incoming(IncomingCall {
                link_id: "l".into(),
                remote_identity: "r".into(),
                remote_lxmf_destination: "d".into(),
                remote_name: Some("Jo".into()),
            })),
            json!({
                "type": "incoming", "link_id": "l", "remote_identity": "r",
                "remote_lxmf_destination": "d", "remote_name": "Jo",
            }),
        );
        pins::<VoiceCallUpdate>(
            CallUpdate::Event(CallEvent::Terminated {
                link_id: "l".into(),
                reason: None,
            }),
            json!({"type": "terminated", "link_id": "l", "reason": null}),
        );
    }

    #[test]
    fn message_steps_carry_only_what_they_have() {
        pins::<LxmfStep>(
            MessageStep {
                step: "error".into(),
                message: Some("Empty message".into()),
                ..MessageStep::default()
            },
            json!({"step": "error", "message": "Empty message"}),
        );
        pins::<LxmfStep>(
            MessageStep {
                step: "cancelled".into(),
                client_msg_id: Some("c".into()),
                stop: Some(StopReport {
                    only_waiting: false,
                    ok: true,
                    stop_scope: "preparation".into(),
                    preparation_stopped: true,
                    live_owner_stopped: false,
                    row_marked_stopped: false,
                    stopped_retrying: false,
                    may_have_left_device: false,
                }),
                ..MessageStep::default()
            },
            json!({
                "step": "cancelled", "client_msg_id": "c", "ok": true,
                "stop_scope": "preparation", "preparation_stopped": true,
                "live_owner_stopped": false, "row_marked_stopped": false,
                "stopped_retrying": false, "may_have_left_device": false,
            }),
        );
    }

    #[test]
    fn configured_interfaces_keep_their_options() {
        pins::<HubInterfacesUpdate>(
            interfaces::HubInterfaces {
                tcp_client: vec![interfaces::ConfiguredInterface {
                    name: "Hub".into(),
                    kind: "TCPClientInterface".into(),
                    enabled: true,
                    ifac_size: None,
                    ifac_error: None,
                    ifac_migration: None,
                    options: BTreeMap::from([("target_port".into(), "4242".into())]),
                }],
                ..interfaces::HubInterfaces::default()
            },
            json!({
                "rnode": [], "auto": [], "tcp_server": [], "backbone_client": [],
                "backbone_server": [], "ble_peer": [], "mobile_hardware": {},
                "transport": {
                    "mode": "", "enabled": false, "configured_enabled": false,
                    "suppressed": false,
                },
                "lifecycle": {
                    "paused_all": false, "paused_names": [], "ble_peer_paused": false,
                    "paused_count": 0, "off": [],
                },
                "tcp_client": [{
                    "name": "Hub", "type": "TCPClientInterface", "enabled": true,
                    "target_port": "4242",
                }],
            }),
        );
    }

    #[test]
    fn activity_counts_travel_as_decimal_strings() {
        assert_eq!(
            serde_json::to_value(activity::DecimalU64(u64::MAX)).unwrap(),
            json!("18446744073709551615")
        );
        assert!(serde_json::from_value::<activity::DecimalU64>(json!(7)).is_err());
        let value = activity::ActivityValue::Identifier(activity::MaskedIdentifier {
            kind: activity::IdentifierKind::Peer,
            pseudonym: "p".into(),
            ordinal: None,
        });
        assert_eq!(
            serde_json::to_value(value).unwrap(),
            json!({"type": "identifier", "value": {"kind": "peer", "pseudonym": "p"}})
        );
    }

    #[test]
    fn settings_patches_name_only_what_changed() {
        pins::<AppSettingsUpdated>(
            settings::AppSettingsPatch {
                text_scale_percent: Some(110),
                ..settings::AppSettingsPatch::default()
            },
            json!({"text_scale_percent": 110}),
        );
    }

    #[test]
    fn audio_streams_open_and_close_by_id() {
        pins::<AudioOpen>(
            voice::AudioOpen {
                stream_in: Some(1),
                stream_out: Some(2),
                purpose: voice::AudioPurpose::Call,
                sample_rate: 48_000,
                channels: 1,
                frame_ms: 20,
            },
            json!({"stream_in": 1, "stream_out": 2, "purpose": "call", "sample_rate": 48000,
                   "channels": 1, "frame_ms": 20}),
        );
        pins::<AudioClose>(
            voice::AudioClose {
                stream_in: None,
                stream_out: Some(3),
                reason: Some(voice::AudioCloseReason::Replaced),
            },
            json!({"stream_out": 3, "reason": "replaced"}),
        );
    }

    #[test]
    fn every_event_has_one_name() {
        let names: BTreeSet<_> = NAMES.iter().collect();
        assert_eq!(names.len(), NAMES.len());

        struct Count(usize);
        impl Visitor for Count {
            fn visit<E: Event>(&mut self) {
                assert!(NAMES.contains(&E::NAME));
                self.0 += 1;
            }
        }
        let mut count = Count(0);
        visit_all(&mut count);
        assert_eq!(count.0, NAMES.len());
        assert!(IDENTITY_CHANGES.iter().all(|name| NAMES.contains(name)));
    }
}
