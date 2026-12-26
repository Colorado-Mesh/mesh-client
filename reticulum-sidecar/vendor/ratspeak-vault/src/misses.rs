//! Wrong passcodes, and how long each makes the next try wait.

use std::path::Path;
use std::time::Duration;

use serde::{Deserialize, Serialize};

use rns_identity::persistence::read_file_bounded;

const MINUTE: u64 = 60;
const HOUR: u64 = 60 * MINUTE;
const DAY: u64 = 24 * HOUR;

/// How long the miss that made `count` waits.
pub fn wait_after(count: u32) -> Duration {
    Duration::from_secs(match count {
        0..=2 => 0,
        3 => 10 * MINUTE,
        4 => HOUR,
        5 => DAY,
        6 => 7 * DAY,
        _ => 30 * DAY,
    })
}

/// Wrong passcodes since the last right one, and how much of their wait has
/// passed.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Misses {
    pub(crate) count: u32,
    pub(crate) waited: u64,
    /// The device's uptime when `waited` was right.
    up: u64,
}

impl Misses {
    pub(crate) fn of(count: u32) -> Self {
        Self {
            count,
            ..Self::default()
        }
    }

    pub(crate) fn left(&self) -> Duration {
        wait_after(self.count).saturating_sub(Duration::from_secs(self.waited))
    }

    /// Time is only ever credited from the device's uptime, never its clock.
    /// An uptime that went back is a restart: what it says now has passed
    /// since then, so no restart shortens a wait.
    pub(crate) fn at(&self, up: Duration) -> Self {
        let up = up.as_secs();
        let passed = up.checked_sub(self.up).unwrap_or(up);
        Self {
            count: self.count,
            waited: self.waited.saturating_add(passed),
            up,
        }
    }

    pub(crate) fn missed(&self, up: Duration) -> Self {
        Self {
            count: self.count.saturating_add(1),
            waited: 0,
            up: up.as_secs(),
        }
    }

    pub(crate) fn from_bytes(bytes: &[u8]) -> Option<Self> {
        serde_json::from_slice(bytes).ok()
    }

    pub(crate) fn to_bytes(self) -> Vec<u8> {
        serde_json::to_vec(&self).unwrap_or_default()
    }

    pub(crate) fn read(path: &Path) -> std::io::Result<Option<Self>> {
        Ok(read_file_bounded(path, 1024)?
            .as_deref()
            .and_then(Self::from_bytes))
    }
}
