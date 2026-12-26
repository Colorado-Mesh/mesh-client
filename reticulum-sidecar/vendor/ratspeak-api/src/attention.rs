//! What may want the user's attention. The host alerts no one itself: it
//! reports these facts for the active identity, and an app such as the
//! messenger decides whether and how to show them.

use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Attention {
    /// A message that passed every check and was stored.
    Message {
        /// The sender's LXMF destination.
        source: String,
        /// The sender as the host knows them: a contact's name, an announced
        /// name, or a short form of the hash.
        name: String,
        /// The message's text, its title first when it has one.
        text: String,
        /// It carries an image, a file or a voice message.
        attachment: bool,
        /// The message's LXMF FIELD_RENDERER, so Markdown can be shown as
        /// plain text.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        renderer: Option<u8>,
        /// The conversation's label once the sender has several; the alert
        /// then reads "Name · Conversation".
        #[serde(default, skip_serializing_if = "Option::is_none")]
        conversation: Option<String>,
        /// LXMF FIELD_THREAD hex of its conversation; empty is Main.
        #[serde(default, skip_serializing_if = "String::is_empty")]
        thread: String,
        /// The conversation is muted: an app shows no alert for it.
        #[serde(default)]
        muted: bool,
    },
    /// A game action that applied.
    Game {
        session_id: String,
        app_id: String,
        /// The game's own name.
        game: String,
        from: String,
        name: String,
        command: String,
        /// The action opened a session this identity did not have.
        new_session: bool,
    },
    /// A room's newest activity in a batch the host stored, when the room's
    /// notification level allows it; at most one per room and batch.
    Channel {
        hub: String,
        room: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        nickname: Option<String>,
        /// From the hub itself rather than a person.
        notice: bool,
        text: String,
        mentioned: bool,
    },
    /// A call ringing now.
    Call {
        link_id: String,
        from: String,
        name: String,
    },
}
