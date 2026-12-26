//! Conversations, messages, reactions, attachments and stored files.

use serde::{Deserialize, Serialize};

crate::commands! {
    /// Every conversation of the active identity, newest first.
    ListConversations = "api_lxmf_conversations" {} -> Vec<ConversationSummary>;
    /// One conversation's messages; `hash` is the peer's LXMF destination.
    /// `thread` absent or empty is Main; opening marks it read.
    GetConversation = "get_conversation" { hash: String, thread: Option<String> } -> Conversation;
    /// Mark a conversation read and return the new unread total.
    MarkRead = "mark_read" { hash: String, thread: Option<String> } -> UnreadTotal;
    /// Every conversation with `hash`, or only `thread` (Main stays, empty).
    DeleteConversation = "delete_conversation" { hash: String, thread: Option<String> } -> ConversationRemoved;
    /// The conversations with `hash`: Main plus each extra one.
    GetConversationThreads = "get_conversation_threads" { hash: String } -> ConversationThreads;
    /// Start an extra conversation with `hash`; no `name` keeps the numbered label.
    CreateConversationThread = "create_conversation_thread" { hash: String, name: Option<String> } -> ConversationThreadCreated;
    /// Rename an extra conversation; Main keeps its name.
    RenameConversationThread = "rename_conversation_thread" { hash: String, thread: String, name: Option<String> } -> ConversationThreadsReply;
    /// Delete chosen messages of one conversation on this device only; `ids`
    /// are message ids (at most 500). Refused while any is still sending.
    DeleteMessages = "delete_messages" { hash: String, ids: Vec<String> } -> MessagesDeleted;
    HideConversation = "hide_conversation" { hash: String } -> ConversationRemoved;
    /// Mute or unmute a conversation with `hash`: its messages still arrive
    /// and count in its own row, but leave the unread total, and its
    /// `attention` says `muted`.
    SetConversationMuted = "set_conversation_muted" { hash: String, muted: bool } -> ConversationMuted;
    /// The active identity's muted conversations.
    ListMutedConversations = "api_muted_conversations" {} -> MutedConversations;
    SearchMessages = "api_search_messages" { q: Option<String> } -> Vec<Message>;
    /// Size limits for incoming and outgoing messages.
    GetMessageLimits = "api_lxmf_limits" {} -> MessageLimits;

    SendMessage = "send_lxmf_message" { args: SendLxmfArgs } -> SendOutcome;
    SendReply = "send_lxmf_reply" { args: SendReplyArgs } -> SendOutcome;
    SendReaction = "send_reaction" { args: SendReactionArgs } -> ();
    /// Wake the oldest waiting message in this message's queue.
    TryWaitingNow = "try_waiting_now" { args: MessageIdArgs } -> MessageAction;
    /// How one of the active identity's own sent messages is getting on,
    /// from its outbox and the router; works with Activity off.
    GetMessageDelivery = "api_message_delivery" { msg_id: String } -> MessageDelivery;
    /// Send the stored message again with its original message id.
    RetryMessage = "retry_lxmf_message" { args: RetryLxmfMessageArgs } -> MessageAction;
    /// Cancel a message that has not been delivered yet.
    CancelMessage = "cancel_lxmf_message" { args: CancelLxmfMessageArgs } -> SendOutcome;

    /// Start staging an attachment; append its bytes, then send it.
    BeginAttachmentStage = "begin_attachment_stage" {
        args: BeginAttachmentStageArgs,
    } -> AttachmentStage;
    AppendAttachmentStage = "append_attachment_stage" {
        args: AppendAttachmentStageArgs,
    } -> StageWritten;
    CancelAttachmentStage = "cancel_attachment_stage" { token: String } -> StageCancelled;
    InspectImageAttachmentStage = "inspect_image_attachment_stage" {
        args: ImageAttachmentStageArgs,
    } -> ImageAttachmentInspection;
    PrepareImageAttachmentStage = "prepare_image_attachment_stage" {
        args: PrepareImageAttachmentStageArgs,
    } -> PreparedImage;
    MarkImageAttachmentStageAsFile = "mark_image_attachment_stage_as_file" {
        args: ImageAttachmentStageArgs,
    } -> StagedAsFile;
    SendStagedAttachment = "send_lxmf_with_staged_attachment" {
        args: SendStagedAttachmentArgs,
    } -> SendOutcome;

    /// A stored attachment's description, before reading it in chunks.
    GetFileMetadata = "api_file_metadata" { stored_name: String } -> FileMetadata;
    ReadFileChunk = "api_file_read_chunk" { stored_name: String, offset: u64, length: usize } -> bytes;

    ConversationByDestination = "api_conversation" { dest_hash: String } -> Vec<Message>;
    ListFiles = "api_files" {} -> Vec<ReceivedFile>;
    SendPropagated = "send_lxmf_propagated" { args: SendPropagatedArgs } -> SendOutcome;
    /// Send inline base64 attachment data; staging is preferred for large files.
    SendWithAttachment = "send_lxmf_with_attachment" {
        args: SendWithAttachmentArgs,
    } -> SendOutcome;

    /// Sign and encrypt a paper message (`lxm://`) for `dest_hash` and store
    /// it; it never enters the network. `paper_too_long` names the overage.
    CreatePaperMessage = "create_paper_message" {
        dest_hash: String,
        content: String,
        title: Option<String>,
        thread: Option<String>,
    } -> PaperCreated;
    /// The stored `lxm://` URI of one outbound paper message.
    GetPaperUri = "get_paper_uri" { message_id: String } -> PaperUri;
    /// Decode a paper URI for the active identity without storing it.
    PreviewPaperMessage = "preview_paper_message" { uri: String } -> PaperPreview;
    /// File a paper URI as a received message.
    AddPaperMessage = "add_paper_message" { uri: String } -> PaperAdded;
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct SendLxmfArgs {
    pub dest_hash: String,
    pub content: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub delivery_method: Option<String>,
    /// Echoed back in `lxmf_step` so the optimistic UI row reconciles. A send
    /// retried with the same id answers with the message the first one made.
    #[serde(default)]
    pub client_msg_id: Option<String>,
    /// The identity the message was written under; the host refuses it under
    /// any other, so a retried send never leaves from another identity.
    #[serde(default)]
    pub identity_hash: Option<String>,
    /// LXMF FIELD_RENDERER: 2 (Markdown) is sent; none or 0 sends plain text.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub renderer: Option<u8>,
    /// LXMF FIELD_THREAD hex of an extra conversation; absent for Main.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thread: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct SendReplyArgs {
    pub dest_hash: String,
    pub content: String,
    /// LXMF title; none or empty sends none.
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub reply_to_id: Option<String>,
    #[serde(default)]
    pub reply_to_preview: Option<String>,
    #[serde(default)]
    pub delivery_method: Option<String>,
    #[serde(default)]
    pub client_msg_id: Option<String>,
    /// The identity the message was written under; the host refuses it under
    /// any other, so a retried send never leaves from another identity.
    #[serde(default)]
    pub identity_hash: Option<String>,
    /// LXMF FIELD_RENDERER: 2 (Markdown) is sent; none or 0 sends plain text.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub renderer: Option<u8>,
    /// LXMF FIELD_THREAD hex of an extra conversation; absent for Main.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thread: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct SendReactionArgs {
    pub dest_hash: String,
    pub message_id: String,
    pub emoji: String,
    /// `add` or `remove`.
    #[serde(default = "default_reaction_action")]
    pub action: String,
    #[serde(default)]
    pub delivery_method: Option<String>,
}

fn default_reaction_action() -> String {
    "add".to_string()
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct SendPropagatedArgs {
    pub dest_hash: String,
    pub content: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub client_msg_id: Option<String>,
    /// The identity the message was written under; the host refuses it under
    /// any other, so a retried send never leaves from another identity.
    #[serde(default)]
    pub identity_hash: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct SendWithAttachmentArgs {
    pub dest_hash: String,
    #[serde(default)]
    pub content: Option<String>,
    /// LXMF title; none or empty sends none.
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub delivery_method: Option<String>,
    #[serde(default)]
    pub image_data: Option<String>,
    #[serde(default)]
    pub image_mime: Option<String>,
    #[serde(default)]
    pub file_data: Option<String>,
    #[serde(default)]
    pub file_name: Option<String>,
    #[serde(default)]
    pub client_msg_id: Option<String>,
    /// The identity the message was written under; the host refuses it under
    /// any other, so a retried send never leaves from another identity.
    #[serde(default)]
    pub identity_hash: Option<String>,
    /// LXMF FIELD_RENDERER: 2 (Markdown) is sent; none or 0 sends plain text.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub renderer: Option<u8>,
    /// LXMF FIELD_THREAD hex of an extra conversation; absent for Main.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thread: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct CancelLxmfMessageArgs {
    pub msg_id: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct BeginAttachmentStageArgs {
    pub file_name: String,
    pub mime: String,
    pub declared_size: usize,
    #[serde(default)]
    pub dest_hash: Option<String>,
    #[serde(default)]
    pub is_image: bool,
    /// An image the app already resized and stripped of its metadata, as
    /// Ratspeak does on iPhone and iPad; the host checks it at send.
    #[serde(default, skip_serializing_if = "crate::is_false")]
    pub prepared: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct AppendAttachmentStageArgs {
    pub token: String,
    pub offset: usize,
    pub data_base64: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ImageAttachmentStageArgs {
    pub token: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct PrepareImageAttachmentStageArgs {
    pub token: String,
    pub profile: ImageSizeProfile,
    #[serde(default)]
    pub automatic: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum ImageSizeProfile {
    Small,
    Medium,
    Large,
    Actual,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct SendStagedAttachmentArgs {
    pub dest_hash: String,
    #[serde(default)]
    pub content: Option<String>,
    /// LXMF title; none or empty sends none.
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub delivery_method: Option<String>,
    pub staging_token: String,
    #[serde(default)]
    pub client_msg_id: Option<String>,
    /// The identity the message was written under; the host refuses it under
    /// any other, so a retried send never leaves from another identity.
    #[serde(default)]
    pub identity_hash: Option<String>,
    /// LXMF FIELD_RENDERER: 2 (Markdown) is sent; none or 0 sends plain text.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub renderer: Option<u8>,
    /// LXMF FIELD_THREAD hex of an extra conversation; absent for Main.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thread: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct FileMetadata {
    pub mime: String,
    pub filename: String,
    pub size: u64,
    pub chunk_bytes: usize,
    pub inline_image: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image_width: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image_height: Option<u32>,
}

/// One stored message.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct Message {
    /// The host retains the signed parts needed to retry this row.
    #[serde(default)]
    pub retryable: bool,
    pub id: String,
    pub source: String,
    pub destination: String,
    pub content: String,
    pub title: String,
    pub timestamp: f64,
    pub state: String,
    pub direction: String,
    pub rtt_ms: Option<f64>,
    pub hops: Option<i64>,
    pub path: Option<String>,
    pub identity_id: String,
    pub image: Option<MessageFile>,
    /// At most one; a list for older apps.
    pub attachments: Option<Vec<MessageFile>>,
    pub audio: Option<MessageAudio>,
    pub reply_to_id: String,
    pub reply_to_preview: String,
    pub game_id: String,
    pub game_action: String,
    pub game_move_san: String,
    pub delivery_method: Option<String>,
    /// Present in conversations, absent from search results.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reactions: Option<Vec<Reaction>>,
    /// The id the sending client gave an outbound message, so an app can
    /// match the row it showed while sending.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client_msg_id: Option<String>,
    /// The message's LXMF FIELD_RENDERER, when it carried one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub renderer: Option<u8>,
    /// The exact `lxm://` URI of an outbound paper message.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub paper_uri: Option<String>,
    /// LXMF FIELD_THREAD hex of the conversation it belongs to; empty is Main.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub thread: String,
    /// Decoded LXMF FIELD_RESULTS (an rsNode reply), when it carried any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub results: Option<serde_json::Value>,
    /// A copy of the current attempt has left the host.
    #[serde(default)]
    pub copy_sent: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct MessageIdArgs {
    pub msg_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct RetryLxmfMessageArgs {
    pub msg_id: String,
    pub delivery_method: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct MessageAction {
    pub ok: bool,
    pub msg_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub method: Option<String>,
}

/// A stored image or attachment; `unavailable` once its file is gone.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct MessageFile {
    pub filename: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stored_name: Option<String>,
    #[serde(default, skip_serializing_if = "crate::is_false")]
    pub unavailable: bool,
}

/// A voice message; `unavailable` once its file is gone.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct MessageAudio {
    pub mode: u8,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stored_name: Option<String>,
    pub supported: bool,
    #[serde(default, skip_serializing_if = "crate::is_false")]
    pub unavailable: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct Reaction {
    pub sender: String,
    pub emoji: String,
    pub timestamp: f64,
}

/// A conversation's latest message; also the `conversations_update` event's rows.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ConversationSummary {
    pub hash: String,
    pub display_name: Option<String>,
    pub last_message: String,
    pub last_direction: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_state: Option<String>,
    #[serde(default)]
    pub last_msg_id: String,
    pub timestamp: f64,
    pub unread: i64,
    pub is_contact: bool,
    /// The latest message's renderer, so a preview can be shown as plain text.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview_renderer: Option<u8>,
    /// The conversation the latest message is in; empty is Main.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub thread: String,
    /// That conversation's label, once the peer has more than Main.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thread_label: Option<String>,
    /// Muted: no alert, and outside the unread total.
    #[serde(default)]
    pub muted: bool,
}

/// A conversation's mute changed; also the `conversation_muted` event.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ConversationMuted {
    pub hash: String,
    pub muted: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct MutedConversations {
    /// Peers' LXMF destinations.
    pub hashes: Vec<String>,
}

/// One conversation opened: `thread` empty is Main.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct Conversation {
    pub hash: String,
    #[serde(default)]
    pub thread: String,
    pub messages: Vec<Message>,
    /// The peer's conversations.
    #[serde(default)]
    pub threads: ConversationThreads,
    pub unread_total: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct UnreadTotal {
    pub unread_total: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct MessagesDeleted {
    pub hash: String,
    /// How many of the chosen messages were deleted.
    pub deleted: usize,
    /// Absent when the identity changed before the removal finished.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unread_total: Option<i64>,
}

/// The messages a selection delete removed from one conversation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct DeletedMessageIds {
    pub hash: String,
    pub ids: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ConversationRemoved {
    pub hash: String,
    /// The one conversation removed; absent when all of them were.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thread: Option<String>,
    /// Absent when the identity changed before the removal finished.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unread_total: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct MessageLimits {
    pub max_attachment_bytes: usize,
    pub image_size_prompt_bytes: usize,
    pub max_message_bytes: usize,
    pub efficient_resource_bytes: usize,
    pub default_propagation_limit_kb: usize,
    /// The configured propagation node's announced limit, when known.
    pub propagation_transfer_limit_kb: Option<f64>,
    /// This host resizes photos (`prepare_image_attachment_stage`). Ratspeak
    /// Core's iPhone tunnel does not: an app prepares them in its own process
    /// and stages them `prepared`, within `max_attachment_bytes` once resized.
    #[serde(default = "crate::yes")]
    pub prepares_images: bool,
}

/// A send or stop request's result. `cancelled` is sent only when true.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct SendOutcome {
    pub msg_id: Option<String>,
    pub client_msg_id: Option<String>,
    #[serde(default, skip_serializing_if = "crate::is_false")]
    pub cancelled: bool,
    /// What a stop reached; absent for a plain send.
    #[serde(flatten)]
    pub stop: Option<StopReport>,
    /// The image or file this send stored, as its message carries it, so a
    /// window can show the host's copy in place of its own preview.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file: Option<MessageFile>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct StopReport {
    pub ok: bool,
    pub stop_scope: String,
    pub preparation_stopped: bool,
    /// The message was waiting locally when stopped.
    #[serde(default, skip_serializing_if = "crate::is_false")]
    pub only_waiting: bool,
    pub live_owner_stopped: bool,
    pub row_marked_stopped: bool,
    pub stopped_retrying: bool,
    /// A copy may already have left this device and can still arrive.
    pub may_have_left_device: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct AttachmentStage {
    pub token: String,
    /// The largest chunk `append_attachment_stage` accepts.
    pub chunk_bytes: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct StageWritten {
    pub written: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct StageCancelled {
    pub cancelled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct StagedAsFile {
    pub token: String,
    pub as_file: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum ImageAttachmentDisposition {
    Still,
    Animated,
    Unsupported,
    TooLarge,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ImageSizeOption {
    pub profile: ImageSizeProfile,
    pub label: String,
    pub recommended: bool,
    pub max_edge: Option<u32>,
    pub byte_ceiling: Option<usize>,
    pub estimated_bytes: usize,
    pub available: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unavailable_reason: Option<String>,
}

/// What a staged image is and the sizes it can be sent at.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ImageAttachmentInspection {
    pub disposition: ImageAttachmentDisposition,
    pub source_bytes: usize,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub mime: Option<String>,
    pub format: Option<String>,
    pub should_prompt: bool,
    pub options: Vec<ImageSizeOption>,
}

/// A staged image resized for sending, with a small preview.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct PreparedImage {
    pub token: String,
    pub file_name: String,
    pub mime: String,
    pub size: usize,
    pub width: u32,
    pub height: u32,
    pub profile: ImageSizeProfile,
    pub preview_mime: String,
    pub preview_base64: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ReceivedFile {
    pub name: String,
    pub stored_name: String,
    pub size: u64,
    pub timestamp: f64,
}

/// A message that just arrived.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct InboundMessage {
    pub id: String,
    pub source: String,
    /// The sender's contact or announced name, when the host looked it up.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_display_name: Option<String>,
    pub destination: String,
    pub content: String,
    pub title: String,
    pub timestamp: f64,
    pub state: String,
    pub direction: String,
    pub reply_to_id: String,
    pub reply_to_preview: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image: Option<MessageFile>,
    /// At most one; a list for older apps.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attachments: Option<Vec<MessageFile>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub audio: Option<MessageAudio>,
    /// The message's LXMF FIELD_RENDERER, when it carried one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub renderer: Option<u8>,
    /// `paper` for a message filed from a paper URI; absent otherwise.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub delivery_method: Option<String>,
    /// The `lxm://` URI of a paper message this identity created.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub paper_uri: Option<String>,
    /// LXMF FIELD_THREAD hex of its conversation; empty is Main.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub thread: String,
    /// Decoded FIELD_RESULTS of a verified sender's reply.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub results: Option<serde_json::Value>,
}

/// A message's next step: its new delivery state, or `sending`, `error`,
/// `cancelled` or `timeout`. Fields a step has no value for are absent.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct MessageStep {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub destination: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wake: Option<String>,
    pub step: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub msg_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client_msg_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub method: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rtt_ms: Option<f64>,
    /// What to tell the user, for `sending` and `error`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    /// The message's size and the propagation node's limit, when it was too large.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub actual_bytes: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit_bytes: Option<usize>,
    /// What a stop reached, for `cancelled`.
    #[serde(flatten)]
    pub stop: Option<StopReport>,
}

/// Progress of a delivery over a link or resource.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct DeliveryProgress {
    pub step: String,
    pub msg_id: String,
    pub client_msg_id: Option<String>,
    pub method: String,
    /// From 0 to 1, for resource transfers.
    pub progress: Option<f64>,
    pub link_id: Option<String>,
    pub dest_hash: String,
    pub attempts: u32,
    pub representation: String,
    pub queued_deliveries: usize,
    pub in_flight_deliveries: usize,
    pub reason: Option<String>,
    /// The stamp being made for the message, absent when none is. A later
    /// progress without it, or any `lxmf_step` for the message, ends it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stamping: Option<MessageStamping>,
}

/// What a stamp is being made for while a message waits to send.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum MessageStamping {
    /// A message stamp for the recipient, or a stamp for the link to it.
    Direct,
    /// A stamp for the Offline Inbox.
    Propagation,
}

/// A message's reactions after one was added or removed.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ReactionUpdate {
    pub message_id: String,
    pub reactions: Vec<Reaction>,
}

/// Unread messages across every conversation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct UnreadCount {
    pub count: i64,
}

/// What a bulk delete removed from the active identity.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct IdentityDataCleared {
    pub messages: bool,
    pub contacts: bool,
}

/// A conversation deleted or hidden.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct RemovedConversation {
    pub ok: bool,
    pub hash: String,
    /// The one conversation removed; absent when all of them were.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thread: Option<String>,
}

/// The system warned of low memory, so staged attachments were dropped.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct MemoryPressure {
    pub critical: bool,
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::{BinaryCommand, Command};

    #[test]
    fn arguments_encode_as_the_host_decodes_them() {
        assert_eq!(MarkRead::NAME, "mark_read");
        assert_eq!(
            serde_json::to_value(MarkRead {
                hash: "ab".into(),
                thread: None,
            })
            .unwrap(),
            json!({ "hash": "ab", "thread": null })
        );
        let read = ReadFileChunk {
            stored_name: "a.png".into(),
            offset: 4,
            length: 8,
        };
        assert_eq!(ReadFileChunk::NAME, "api_file_read_chunk");
        assert_eq!(
            serde_json::to_value(read).unwrap(),
            json!({ "storedName": "a.png", "offset": 4, "length": 8 })
        );
        let reaction: SendReactionArgs = serde_json::from_value(json!({
            "dest_hash": "ab", "message_id": "m1", "emoji": "👍"
        }))
        .unwrap();
        assert_eq!(reaction.action, "add");
        assert_eq!(
            serde_json::to_value(ImageSizeProfile::Actual).unwrap(),
            json!("actual")
        );
    }
}

/// A paper message just created, with its URI for a QR code or link.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct PaperCreated {
    pub message: Message,
    pub paper_uri: String,
    pub uri_chars: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct PaperUri {
    pub paper_uri: String,
}

/// Whether a paper message's signature matches its sender.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum PaperSignature {
    Verified,
    /// The sender's identity is not known, so the signature cannot be checked.
    Unknown,
    Invalid,
}

/// `duplicate` when this identity already holds the message.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum PaperPreviewStatus {
    Ok,
    Duplicate,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct PaperPreview {
    pub status: PaperPreviewStatus,
    pub message_id: String,
    pub source_hash: String,
    pub display_name: Option<String>,
    pub timestamp: f64,
    pub title: String,
    pub content: String,
    pub signature: PaperSignature,
    pub blocked: bool,
}

/// `duplicate` when the message was already filed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum PaperAddedStatus {
    Added,
    Duplicate,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct PaperAdded {
    pub status: PaperAddedStatus,
    pub message_id: String,
    pub source_hash: String,
    /// The stored row's timestamp, for scrolling to it.
    pub timestamp: f64,
}

/// One conversation with a peer: Main (`thread` empty) or an extra one.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ConversationThread {
    /// LXMF FIELD_THREAD hex; empty for Main.
    pub thread: String,
    pub label: String,
    /// Labels unnamed conversations; never reused.
    pub number: i64,
    pub name: Option<String>,
    /// `self` or `contact`.
    pub started_by: String,
    pub opened: bool,
    pub created_at: Option<f64>,
    pub unread: i64,
    pub last_message: Option<String>,
    pub timestamp: Option<f64>,
    pub last_direction: Option<String>,
    pub preview_renderer: Option<i64>,
}

/// A peer's conversations, Main first, and the number the next one takes.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ConversationThreads {
    pub items: Vec<ConversationThread>,
    pub next_number: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ConversationThreadCreated {
    pub thread: String,
    pub threads: ConversationThreads,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ConversationThreadsReply {
    pub threads: ConversationThreads,
}

/// One sent message's delivery, for Delivery details.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct MessageDelivery {
    pub msg_id: String,
    /// The message's state, as its other events name it: `sending`, `sent`,
    /// `delivered`, `propagated`, `waiting`, `failed`, `rejected` or `cancelled`.
    pub state: String,
    /// The method in use or used: `direct`, `opportunistic` or `propagated`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub method: Option<String>,
    pub attempts: u32,
    /// `no_path`, `link_failed`, `no_proof`, `rejected`, `too_large`,
    /// `network_off`, `inbox_unreachable`, `attachment_failed` or `other`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_error_code: Option<String>,
    /// Unix seconds, as are the other times.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_try_at: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_try_at: Option<f64>,
    /// When Keep trying to send gives up on it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gives_up_at: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sent_at: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub delivered_at: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rtt_ms: Option<f64>,
    /// 0 to 1 while a transfer runs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub progress: Option<f64>,
    pub route: DeliveryRoute,
    /// The Offline Inbox holding it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub inbox_name: Option<String>,
    pub network: DeliveryNetwork,
}

/// The way to the recipient, where known.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct DeliveryRoute {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<crate::network::WayKind>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub interface_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hops: Option<u32>,
    /// One hop, with no relay between.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub direct: Option<bool>,
}

/// Whether anything can send now, and if not why.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct DeliveryNetwork {
    pub can_send: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<DeliveryBlock>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum DeliveryBlock {
    /// Every connection is off.
    Off,
    /// Everything is paused.
    Paused,
    /// Connections are on, none is up.
    NoneUp,
    /// No server and no radio is set up.
    NotConnected,
}
