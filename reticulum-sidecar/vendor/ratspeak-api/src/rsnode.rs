//! rsNode devices managed from their conversation: firmware updates over the node's
//! `rsnode.manage` Link.

use serde::{Deserialize, Serialize};

crate::commands! {
    /// Send a staged `.rsota` to an rsNode contact.
    RsnodeUpdateStart = "rsnode_update_start" { args: RsnodeUpdateStartArgs } -> RsnodeUpdateStarted;
    RsnodeUpdateCancel = "rsnode_update_cancel" { dest_hash: String } -> RsnodeUpdateCancelled;
    /// The running update to this node, if any, as its last progress event.
    RsnodeUpdateState = "rsnode_update_state" { dest_hash: String } -> Option<RsnodeUpdateProgress>;
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct RsnodeUpdateStartArgs {
    pub dest_hash: String,
    /// A completed attachment stage holding the `.rsota`.
    pub stage_token: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct RsnodeUpdateStarted {
    pub contact: String,
    pub release: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct RsnodeUpdateCancelled {
    pub cancelled: bool,
}

/// One step of an update; also the `rsnode_update_progress` event.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct RsnodeUpdateProgress {
    pub contact: String,
    /// `connecting`, `sending`, `waiting`, `finishing`, `restarting`, `verifying`, then
    /// `installed`, `rolled_back`, `failed`, `cancelled` or `unconfirmed`.
    pub stage: String,
    pub sent: u32,
    pub total: u32,
    pub release: String,
    pub detail: Option<String>,
}
