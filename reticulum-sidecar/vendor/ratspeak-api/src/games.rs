//! LRGP games played over LXMF.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;

crate::commands! {
    GetAvailableGames = "get_available_games" {} -> Vec<GameManifest>;
    ListGameSessions = "get_all_game_sessions" {} -> Vec<GameSession>;
    SendGameAction = "send_game_action" { args: SendGameActionArgs } -> GameActionResult;
    ResendLastGameAction = "resend_last_game_action" {
        args: ResendLastGameActionArgs,
    } -> GameActionResult;
    MarkGameRead = "mark_game_read" { session_id: String } -> ();
    DeleteGameSession = "delete_game_session" { session_id: String } -> DeletedGameSession;
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct SendGameActionArgs {
    pub dest_hash: String,
    pub app_id: String,
    pub command: String,
    #[serde(default)]
    pub session_id: String,
    #[serde(default)]
    pub payload: Option<serde_json::Value>,
    #[serde(default)]
    pub delivery_method: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ResendLastGameActionArgs {
    pub session_id: String,
    #[serde(default)]
    pub delivery_method: Option<String>,
}

/// A game this host can play, from its LRGP manifest.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct GameManifest {
    pub app_id: String,
    pub version: u32,
    pub display_name: String,
    pub icon: String,
    pub session_type: String,
    pub max_players: u32,
    pub validation: String,
    pub actions: Vec<String>,
    pub preferred_delivery: BTreeMap<String, String>,
    pub ttl: BTreeMap<String, f64>,
}

/// One game session with a contact. `metadata` is the game's own state; the
/// parts the apps read are lifted beside it in `view`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct GameSession {
    pub game_id: String,
    pub session_id: String,
    pub identity_id: String,
    pub my_lxmf_hash: String,
    pub app_id: String,
    pub app_version: i64,
    pub contact_hash: String,
    pub initiator: String,
    pub challenger: String,
    pub status: String,
    pub metadata: Value,
    pub unread: i64,
    pub created_at: f64,
    pub updated_at: f64,
    pub last_action_at: f64,
    #[serde(flatten)]
    pub view: GameView,
}

/// Game state lifted from `metadata`; a key the game does not set is absent.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct GameView {
    /// The game's `board`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub state: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub first_turn: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub my_marker: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub winner: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub terminal: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub draw_offered: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub draw_offered_by: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub move_count: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cancelled_by_initiator: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub delivery_state: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fen: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub legal_moves: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_move: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub in_check: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub my_color: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub terminal_reason: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub draw_offer_reason: Option<Value>,
}

/// The outcome of a game action, also broadcast as `game_action_result`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct GameActionResult {
    pub ok: bool,
    pub session_id: String,
    pub command: String,
    pub msg_id: Option<String>,
    /// Why the action failed, as a stable code.
    pub reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct DeletedGameSession {
    pub session_id: String,
}

/// A contact's sessions after one of them changed.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ActiveGames {
    pub hash: String,
    pub games: Vec<GameSession>,
}

/// An action that arrived from a peer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct GameActionReceived {
    pub session_id: String,
    pub app_id: String,
    pub command: String,
    pub from: String,
    pub applied: bool,
    /// Why the host could not apply it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    /// The peer sent a protocol error instead of an action.
    #[serde(default, skip_serializing_if = "crate::is_false")]
    pub remote_error: bool,
    /// The game rejected the action.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<GameError>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct GameError {
    pub code: String,
    pub msg: String,
}

/// A protocol error a peer reported; its fields are the peer's, unchecked.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct GameProtocolError {
    pub session_id: String,
    pub app_id: String,
    pub from: String,
    pub code: Option<String>,
    pub message: Option<String>,
    /// The command the peer rejected.
    #[serde(rename = "ref")]
    pub refers_to: Option<String>,
}
