//! Identities. The messenger reads the active one; creating, switching,
//! naming, protecting and exporting them belong to the network app, as do
//! hardware identities kept on a PIV security key.

use serde::{Deserialize, Serialize};

use crate::{Ack, Secret};

crate::commands! {
    GetIdentity = "api_identity" {} -> ActiveIdentity;
    ListIdentities = "api_list_identities" {} -> Vec<IdentitySummary>;
    /// Unlock the app with its passcode, or else the active identity with its
    /// security key's PIN, or a PIN of its own from before the app had one.
    UnlockIdentity = "unlock_identity" { secret: Secret } -> UnlockOutcome;

    /// A fresh recoverable identity; its phrase is shown once.
    CreateIdentity = "api_create_identity" { args: CreateIdentityArgs } -> IdentityImported;
    /// A key, backup or Reticulum identity file, in base64.
    ImportIdentityBase64 = "api_import_identity_base64" { args: ImportIdentityArgs } -> IdentityImported;
    /// Decode an import without saving it.
    PreviewIdentityImport = "api_preview_identity_import_base64" {
        args: ImportIdentityArgs,
    } -> IdentityPreview;
    /// A software identity from a recovery phrase.
    RestoreSeedIdentity = "restore_seed_identity" { args: RestoreSeedArgs } -> IdentityImported;
    SwitchIdentity = "switch_identity" { hash: String } -> IdentitySwitched;
    ActivateIdentity = "api_activate_identity" { hash_hex: String } -> IdentitySwitched;
    /// `cascade` also deletes the identity's conversations and files.
    DeleteIdentity = "api_delete_identity" { hash_hex: String, cascade: Option<bool> } -> ();
    SetDisplayName = "api_set_display_name" { args: DisplayNameArgs } -> DisplayNameSet;
    SetIdentityStatus = "set_identity_status" { status: Option<String> } -> IdentityStatusSet;
    /// Save the active identity's name and status together, announcing once
    /// if either changed; a field left out stays as it is.
    SetProfile = "set_profile" { display_name: Option<String>, status: Option<String> } -> ProfileSaved;

    SetIdentityPasscode = "set_identity_passcode" { args: SetPasscodeArgs } -> Ack;
    RemoveIdentityPasscode = "remove_identity_passcode" { args: RemovePasscodeArgs } -> Ack;
    RevealIdentityMnemonic = "reveal_identity_mnemonic" {
        args: RevealMnemonicArgs,
    } -> RevealedMnemonic;
    /// Record that an identity's phrase or a backup of it was `saved`, or that
    /// the reminder to save it was `dismissed`, which never undoes `saved`.
    SetIdentityBackup = "set_identity_backup" { hash: String, backup: BackupState } -> Ack;
    /// A backup file sealed with `passcode`. Like every key export it takes the
    /// identity's own passcode (`identity_passcode`) when it has one, otherwise
    /// `confirmed`.
    ExportIdentityBackup = "api_export_identity_backup_base64" {
        hash_hex: String,
        passcode: Secret,
        identity_passcode: Option<Secret>,
        confirmed: Option<bool>,
    } -> IdentityBackup;
    /// The private key. Takes the identity's passcode when it has one,
    /// otherwise `confirmed`.
    ExportReticulumIdentity = "api_export_identity_reticulum_base64" {
        hash_hex: String,
        passcode: Option<Secret>,
        confirmed: Option<bool>,
    } -> ReticulumIdentityExport;
    ExportReticulumIdentityBase32 = "api_export_identity_reticulum_base32" {
        hash_hex: String,
        passcode: Option<Secret>,
        confirmed: Option<bool>,
    } -> ReticulumIdentityExport;

    DetectSecurityKey = "hw_detect" {} -> SecurityKeyDetection;
    /// Keys derived from a new recovery phrase.
    ProvisionRecoverable = "hw_provision_recoverable" {
        pin: Secret,
        current_pin: Option<Secret>,
        nickname: String,
        force: bool,
    } -> HardwareIdentity;
    /// Keys generated on the card, which cannot be recovered.
    ProvisionHardwareOnly = "hw_provision_hardware_only" {
        pin: Secret,
        current_pin: Option<Secret>,
        nickname: String,
        force: bool,
    } -> HardwareIdentity;
    /// Register the keys already on the card.
    ImportSecurityKey = "hw_import_existing" { nickname: String } -> HardwareIdentity;
    /// Write a recovery phrase's keys to the card.
    RestoreToSecurityKey = "hw_restore" {
        phrase: Secret,
        pin: Secret,
        current_pin: Option<Secret>,
        nickname: String,
        force: bool,
    } -> HardwareIdentity;
    /// The PIN the next hardware load uses.
    /// Wipe the card's PIV application.
    ResetSecurityKey = "hw_reset_piv" {} -> Ack;
    ChangeSecurityKeyPin = "hw_change_pin" {
        hash: String,
        current_pin: Secret,
        new_pin: Secret,
    } -> Ack;
    RemoveHardwareIdentity = "hw_remove" { hash: String } -> HardwareIdentityRemoved;
    ActivateHardwareIdentity = "hw_activate_and_unlock" {
        hash: String,
        pin: Secret,
    } -> HardwareActivation;
    /// The profile Ratspeak staged for Ratspeak Core to take; Ratspeak
    /// Network's.
    GetHandover = "api_handover" {} -> HandoverOffer;
    /// Take every identity Ratspeak staged beside this host's own, merging one
    /// already here; `switch_to` then switches to the one Ratspeak was using.
    /// Ratspeak Core's. Progress arrives as `handover_progress`.
    ImportHandover = "import_handover" { switch_to: bool } -> HandoverImported;
}

/// Ratspeak's staged profile. With no identity here, `takes_whole`: the host
/// takes the whole profile when it next starts, instead of importing.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct HandoverOffer {
    pub staged: bool,
    pub takes_whole: bool,
    pub identities: Vec<OfferedIdentity>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct OfferedIdentity {
    pub identity_hash: String,
    pub lxmf_address: String,
    pub display_name: String,
    pub messages: u64,
    pub contacts: u64,
    /// The identity Ratspeak was using.
    pub in_use: bool,
    /// Already here, so importing merges; `adds_*` count what it brings.
    pub here: bool,
    pub adds_messages: u64,
    pub adds_contacts: u64,
    /// A PIN protects it; it carries over unchanged.
    pub protected: bool,
    /// A security key holds it.
    pub hardware: bool,
    /// Taken by an earlier import that did not finish the rest.
    pub imported: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct HandoverImported {
    pub results: Vec<HandoverResult>,
    /// The identity switched to.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub switched: Option<String>,
    /// Every identity was taken and the staged profile is gone; Ratspeak may
    /// delete its own copy.
    pub received: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct HandoverResult {
    pub identity_hash: String,
    pub result: HandoverCode,
    /// What stopped it, for Copy details.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

/// How one identity's import ended. Any but `added` and `merged` leaves it
/// staged for another try.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum HandoverCode {
    Added,
    Merged,
    NoSpace,
    Unreadable,
    /// Written by a newer Ratspeak; update Ratspeak Core.
    Newer,
    Failed,
}

/// One identity's import: `done` of `total` items, then its result.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct HandoverProgress {
    pub identity_hash: String,
    pub done: u64,
    pub total: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result: Option<HandoverCode>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct CreateIdentityArgs {
    #[serde(default)]
    pub nickname: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ImportIdentityArgs {
    pub key: Secret,
    #[serde(default)]
    pub nickname: Option<String>,
    /// Opens a passcode-sealed backup.
    #[serde(default)]
    pub passcode: Option<Secret>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct RestoreSeedArgs {
    pub phrase: Secret,
    #[serde(default)]
    pub nickname: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct SetPasscodeArgs {
    pub hash: String,
    pub passcode: Secret,
    /// Required only when changing an existing passcode.
    #[serde(default)]
    pub current: Option<Secret>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct RemovePasscodeArgs {
    pub hash: String,
    pub passcode: Secret,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct RevealMnemonicArgs {
    pub hash: String,
    /// Required only when the identity is passcode-protected.
    #[serde(default)]
    pub passcode: Option<Secret>,
    /// Required when it is not.
    #[serde(default)]
    pub confirmed: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct DisplayNameArgs {
    #[serde(default)]
    pub display_name: Option<String>,
}

/// An identity was added; `activated` when it became the active one.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct IdentityImported {
    pub hash: String,
    pub lxmf_hash: String,
    pub format: String,
    pub activated: bool,
    /// A created identity's recovery phrase, shown once.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mnemonic: Option<Secret>,
}

/// What an import would add.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct IdentityPreview {
    pub format: String,
    /// Always `private`.
    pub kind: String,
    pub identity_hash: String,
    pub lxmf_hash: String,
    pub activatable: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct DisplayNameSet {
    pub display_name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct IdentityStatusSet {
    pub status: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ProfileSaved {
    pub display_name: String,
    pub status: String,
    /// Something changed, so the identity announced.
    pub announced: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct RevealedMnemonic {
    pub mnemonic: Secret,
}

/// A passcode-sealed identity backup file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct IdentityBackup {
    pub backup_base64: String,
    pub file_name: String,
    pub identity_hash: String,
    pub lxmf_hash: String,
    pub format: String,
}

/// A private key as a Reticulum identity file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ReticulumIdentityExport {
    /// The file, base64-encoded.
    pub data_base64: Secret,
    /// The file's base32 text, for the text export.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<Secret>,
    pub file_name: String,
    pub identity_hash: String,
    pub lxmf_hash: String,
    pub format: String,
}

/// The inserted security key, when one was found.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct SecurityKeyDetection {
    pub detected: bool,
    pub device_type: String,
    pub serial: Option<u32>,
    pub firmware: Option<String>,
    pub firmware_ok: bool,
    pub error: Option<String>,
    /// An identity this key already backs; provisioning would overwrite it.
    pub existing: Option<SecurityKeyOwner>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct SecurityKeyOwner {
    pub hash: String,
    pub nickname: String,
    /// Slots are occupied but no local identity matches them.
    #[serde(default)]
    pub on_card_only: bool,
}

/// A hardware identity was registered.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct HardwareIdentity {
    pub hash: String,
    pub lxmf_hash: String,
    /// Recoverable provisioning only: the phrase, shown once.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mnemonic: Option<Secret>,
    /// Key-only provisioning only: the key's new PUK, shown once.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub puk: Option<Secret>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct HardwareIdentityRemoved {
    pub removed: bool,
    /// No identity is left.
    pub needs_setup: bool,
}

/// Activating a hardware identity also unlocks it with the PIN given.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct HardwareActivation {
    pub ok: bool,
    pub hash: String,
    #[serde(flatten)]
    pub failure: Option<UnlockFailure>,
}

/// The active identity; `exists` is false until one is set up.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ActiveIdentity {
    pub exists: bool,
    pub hash: Option<String>,
    pub lxmf_destination: Option<String>,
    pub display_name: String,
    pub status: String,
    pub nickname: String,
    pub is_hardware: bool,
}

/// One stored identity, as the database keeps it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct IdentityRecord {
    pub hash: String,
    pub lxmf_hash: String,
    pub nickname: String,
    pub display_name: String,
    pub status: String,
    pub created_at: f64,
    pub last_used: Option<f64>,
    #[serde(with = "crate::flag")]
    #[cfg_attr(feature = "schema", schemars(with = "i64"))]
    pub is_active: bool,
    pub propagation_node: String,
    #[serde(with = "crate::flag")]
    #[cfg_attr(feature = "schema", schemars(with = "i64"))]
    pub propagation_enabled: bool,
    pub propagation_mode: String,
    #[serde(with = "crate::flag")]
    #[cfg_attr(feature = "schema", schemars(with = "i64"))]
    pub propagation_auto_favor_static: bool,
}

/// A stored identity with what this device knows about its key.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct IdentitySummary {
    #[serde(flatten)]
    pub record: IdentityRecord,
    pub is_hardware: bool,
    /// Sealed at rest with a passcode.
    pub passcode_protected: bool,
    /// A recovery phrase can be shown again.
    pub has_mnemonic: bool,
    /// Absent from hosts that keep no record of it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub backup: Option<BackupState>,
    /// A hardware identity's PIV serial, when its key file records one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hw_serial: Option<u64>,
}

/// Whether the owner has saved what brings an identity back.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum BackupState {
    Unsaved,
    /// Not saved, and the owner wants no reminder.
    Dismissed,
    Saved,
}

/// How a locked identity is protected; `Unknown` when the host found none.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum LockKind {
    Passcode,
    Hardware,
    Unknown,
}

/// An unlock attempt. A wrong secret is an outcome, not an error.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct UnlockOutcome {
    pub ok: bool,
    pub kind: LockKind,
    #[serde(flatten)]
    pub failure: Option<UnlockFailure>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct UnlockFailure {
    pub error: String,
    /// The hardware token blocked its PIN.
    pub locked: bool,
    /// PIN attempts left, when the token reported them.
    pub remaining: Option<u8>,
    /// Wrong passcodes since the last right one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub misses: Option<u32>,
    /// Seconds until another passcode can be tried.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wait_secs: Option<u64>,
}

/// An identity switch began; `generation` is the session it opens.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct IdentitySwitching {
    pub hash: String,
    pub generation: String,
}

/// A switch that did not happen: the identity it was for, and the session now
/// running, which is the previous identity's.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct IdentitySwitchFailed {
    pub hash: String,
    pub generation: String,
    /// Why it did not happen, for the person who asked for it.
    #[serde(default)]
    pub error: String,
}

/// The active identity changed. A locked one carries only its hash until it
/// is unlocked.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct IdentitySwitched {
    pub hash: String,
    #[serde(default, skip_serializing_if = "crate::is_false")]
    pub locked: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lxmf_hash: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub display_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    pub generation: String,
}

/// The active identity's name or status changed, or it finished loading.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct LxmfIdentity {
    pub hash: String,
    pub identity_hash: String,
    pub display_name: String,
    pub status: String,
}

/// The active identity is locked: it timed out, needs its secret, or failed
/// to unlock.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct HardwareLocked {
    pub hash: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<LockKind>,
    /// `timeout` or `secret_required`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// Every identity was erased; the host restarts.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct IdentityReset {
    pub restarting: bool,
}

/// The messenger drops the shared-text drafts kept for `identity`, or for
/// every identity when it is `None` (a factory reset).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct SharedDraftsForgotten {
    pub identity: Option<String>,
}

/// Something about the active identity the user should hear, such as an
/// announce Reticulum refused as too large; shown once.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct IdentityError {
    pub error: String,
}

/// Peers not heard from in a while were forgotten.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct IdentityPruneCompleted {
    pub pruned: usize,
    pub kept: usize,
    /// The age limit, when one is set.
    pub cutoff_days: Option<u32>,
    pub timestamp: f64,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn round_trip<T>(value: &T, wire: serde_json::Value)
    where
        T: Serialize + serde::de::DeserializeOwned + PartialEq + std::fmt::Debug,
    {
        assert_eq!(serde_json::to_value(value).unwrap(), wire);
        assert_eq!(&serde_json::from_value::<T>(wire).unwrap(), value);
    }

    #[test]
    fn only_failed_hardware_activations_carry_failure_details() {
        round_trip(
            &HardwareActivation {
                ok: true,
                hash: "aa".into(),
                failure: None,
            },
            json!({"ok": true, "hash": "aa"}),
        );
        round_trip(
            &HardwareActivation {
                ok: false,
                hash: "aa".into(),
                failure: Some(UnlockFailure {
                    error: "2 attempts remaining".into(),
                    locked: false,
                    remaining: Some(2),
                    misses: None,
                    wait_secs: None,
                }),
            },
            json!({
                "ok": false, "hash": "aa", "error": "2 attempts remaining", "locked": false,
                "remaining": 2,
            }),
        );
    }

    #[test]
    fn recovery_phrases_appear_once_and_never_in_debug_output() {
        let created = IdentityImported {
            hash: "aa".into(),
            lxmf_hash: "bb".into(),
            format: "ratspeak.seed.v1".into(),
            activated: true,
            mnemonic: Some(Secret::new("abandon ability able")),
        };
        assert!(!format!("{created:?}").contains("abandon"));
        round_trip(
            &created,
            json!({
                "hash": "aa", "lxmf_hash": "bb", "format": "ratspeak.seed.v1",
                "activated": true, "mnemonic": "abandon ability able",
            }),
        );
        round_trip(
            &IdentityImported {
                mnemonic: None,
                ..created
            },
            json!({"hash": "aa", "lxmf_hash": "bb", "format": "ratspeak.seed.v1", "activated": true}),
        );
    }

    #[test]
    fn summaries_keep_the_flat_row_shape_with_integer_flags() {
        let summary = IdentitySummary {
            record: IdentityRecord {
                hash: "aa".into(),
                lxmf_hash: "bb".into(),
                nickname: String::new(),
                display_name: "Ada".into(),
                status: String::new(),
                created_at: 1.5,
                last_used: None,
                is_active: true,
                propagation_node: String::new(),
                propagation_enabled: false,
                propagation_mode: "auto".into(),
                propagation_auto_favor_static: true,
            },
            is_hardware: false,
            passcode_protected: true,
            has_mnemonic: true,
            backup: Some(BackupState::Unsaved),
            hw_serial: None,
        };
        let wire = serde_json::to_value(&summary).unwrap();
        assert_eq!(
            wire,
            json!({
                "hash": "aa", "lxmf_hash": "bb", "nickname": "", "display_name": "Ada",
                "status": "", "created_at": 1.5, "last_used": null, "is_active": 1,
                "propagation_node": "", "propagation_enabled": 0, "propagation_mode": "auto",
                "propagation_auto_favor_static": 1, "is_hardware": false,
                "passcode_protected": true, "has_mnemonic": true, "backup": "unsaved",
            })
        );
        assert_eq!(
            serde_json::from_value::<IdentitySummary>(wire).unwrap(),
            summary
        );
    }

    #[test]
    fn only_failed_unlocks_carry_failure_details() {
        let unlocked = UnlockOutcome {
            ok: true,
            kind: LockKind::Hardware,
            failure: None,
        };
        let wire = json!({"ok": true, "kind": "hardware"});
        assert_eq!(serde_json::to_value(&unlocked).unwrap(), wire);
        assert_eq!(
            serde_json::from_value::<UnlockOutcome>(wire).unwrap(),
            unlocked
        );

        let failed = UnlockOutcome {
            ok: false,
            kind: LockKind::Unknown,
            failure: Some(UnlockFailure {
                error: "PIN locked".into(),
                locked: true,
                remaining: None,
                misses: None,
                wait_secs: None,
            }),
        };
        let wire = json!({
            "ok": false, "kind": "unknown", "error": "PIN locked", "locked": true, "remaining": null,
        });
        assert_eq!(serde_json::to_value(&failed).unwrap(), wire);
        assert_eq!(
            serde_json::from_value::<UnlockOutcome>(wire).unwrap(),
            failed
        );
    }
}
