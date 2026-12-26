//! The one passcode that locks Ratspeak and Ratspeak Core together. While
//! locked the network stays up, and the host refuses every read and write but
//! a short list. `unlock_identity` takes the passcode too.

use serde::{Deserialize, Serialize};

use crate::{Ack, Secret};

/// The choices for [`AppLock::minutes`] besides only after a restart. Phones
/// are offered all but 30, and computers 5 and up.
pub const LOCK_MINUTES: &[u32] = &[0, 1, 5, 15, 30, 60];
pub const DEFAULT_LOCK_MINUTES: u32 = if cfg!(any(target_os = "android", target_os = "ios")) {
    5
} else {
    15
};

crate::commands! {
    GetAppLock = "api_app_lock" {} -> AppLock;
    /// A first passcode, or a new one in place of `current`. Refused with
    /// `passcode_too_short`, `passcode_too_common`, `wrong_passcode`, or
    /// `passcode_wait`.
    SetAppPasscode = "set_app_passcode" { passcode: Secret, current: Option<Secret> } -> AppLock;
    RemoveAppPasscode = "remove_app_passcode" { current: Secret } -> AppLock;
    /// One of [`LOCK_MINUTES`] away, or null for only after a restart.
    SetAppLockMinutes = "set_app_lock_minutes" { minutes: Option<u32> } -> AppLock;
    LockApp = "lock_app" {} -> AppLock;
    /// Open a locked app with a recovery phrase or an exported identity (`pin`
    /// opens a protected one), whatever the wait. The passcode ends.
    RecoverAppLock = "recover_app_lock" { secret: Secret, pin: Option<Secret> } -> AppLock;
    /// Someone types or clicks in a window. On a computer, where one can stay
    /// open all day, being away also means this stopped.
    AppInUse = "app_in_use" {} -> Ack;
    /// Let a face or finger open it too, in both apps. Turning it off forgets
    /// every app's key.
    SetAppLockBiometrics = "set_app_lock_biometrics" { enabled: bool } -> AppLock;
    /// An app's own key: the base64 of its uncompressed P-256 point. The
    /// device's secure hardware signs with it only for an enrolled face or
    /// finger.
    AddAppLockKey = "add_app_lock_key" { key: String } -> AppLock;
    /// What the next [`UnlockApp`] signs, once.
    AppLockChallenge = "app_lock_challenge" {} -> LockChallenge;
    /// `signature` is the base64 of an ASN.1 ECDSA SHA-256 signature over
    /// `ratspeak_common::APP_LOCK_PROOF` and the challenge's bytes.
    UnlockApp = "unlock_app" { key: String, signature: String } -> AppLock;
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct LockChallenge {
    /// Base64.
    pub challenge: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct AppLock {
    pub passcode: bool,
    /// The passcode is digits alone, so a phone asks with its number pad; null
    /// when that is not known.
    pub digits: Option<bool>,
    pub locked: bool,
    /// Minutes away before it locks; null is only after a restart.
    pub minutes: Option<u32>,
    /// Wrong passcodes since the last right one, and seconds until another try.
    pub misses: u32,
    pub wait_secs: u64,
    /// The profile is encrypted, so it can have a passcode.
    pub available: bool,
    /// A recovery phrase ended the last passcode, and there is no new one yet.
    pub ended: bool,
    /// A face or finger may open it, and would now: not two weeks after the
    /// passcode was last typed.
    pub biometrics: bool,
    pub biometrics_ready: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct AppLockChanged {
    pub passcode: bool,
    pub locked: bool,
}
