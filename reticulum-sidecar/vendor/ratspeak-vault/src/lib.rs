//! Bounded passcode encryption and recoverable identity-file transitions.
//!
//! Version-one Argon2id + HKDF + token bytes remain unchanged. Every derivation
//! holds one process-wide job permit, including work detached by async cancellation.

pub mod assist;
pub mod backup;
pub mod boot;
pub mod identity_text;
mod misses;
#[cfg(feature = "keystore")]
pub mod native;
#[cfg(feature = "keystore")]
pub mod opened;
pub mod profile_key;
#[cfg(feature = "keystore")]
pub mod recovery;
pub mod seal;
pub mod stored;
mod stretch;

use argon2::Params;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use zeroize::Zeroizing;

use misses::Misses;
use stretch::Stretch;
pub use stretch::on_low_memory;

use rns_crypto::{hkdf, token};
use rns_identity::identity::Identity;
use rns_identity::persistence::{
    DurableFileReceipt, durable_remove, durable_write, read_file_bounded,
};

const VERSION: u32 = 1;
const PRK_LEN: usize = 32;
const KEK_LEN: usize = 64;
pub const MAX_VAULT_JSON_BYTES: usize = 64 * 1024;
pub const MAX_IDENTITY_IMPORT_BYTES: usize = 1024 * 1024;
pub const MAX_BASE64_IMPORT_BYTES: usize = 1_398_104;
pub const MAX_HEX_IMPORT_BYTES: usize = 2 * MAX_IDENTITY_IMPORT_BYTES;
pub const MAX_OUTER_WHITESPACE_BYTES: usize = 4096;
pub const MAX_PASSCODE_BYTES: usize = 1024;
pub const MAX_SEED_BYTES: usize = 4096;
const PRIVATE_KEY_BYTES: usize = 64;
pub const SEED_FILE: &str = "identity.seed";
/// Wrong PINs for an identity of its own, before 2.1 folded those into the
/// app's one passcode.
const PIN_ATTEMPTS_FILE: &str = "pin-attempts";
static JOB_ACTIVE: AtomicBool = AtomicBool::new(false);
#[cfg(test)]
thread_local! {
    static KDF_CALLS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
    static FAIL_STAGE: std::cell::Cell<Option<&'static str>> = const { std::cell::Cell::new(None) };
}
fn transition_checkpoint(stage: &'static str, published: bool) -> Result<(), VaultError> {
    #[cfg(test)]
    if FAIL_STAGE.with(|s| s.get() == Some(stage)) {
        return Err(if published {
            VaultError::RecoveryRequired("injected transition interruption".into())
        } else {
            VaultError::Io("injected transition interruption".into())
        });
    }
    let _ = (stage, published);
    Ok(())
}

#[derive(Debug, Clone, Copy)]
pub struct VaultParams {
    pub m_cost: u32,
    pub t_cost: u32,
    pub p_cost: u32,
}

impl VaultParams {
    pub fn recommended() -> Self {
        #[cfg(any(target_os = "android", target_os = "ios"))]
        {
            Self {
                m_cost: 19 * 1024,
                t_cost: 2,
                p_cost: 1,
            }
        }
        #[cfg(not(any(target_os = "android", target_os = "ios")))]
        {
            Self {
                m_cost: 47 * 1024,
                t_cost: 3,
                p_cost: 1,
            }
        }
    }

    fn checked(self) -> Result<Params, VaultError> {
        if !(1..=4).contains(&self.p_cost)
            || !(1..=8).contains(&self.t_cost)
            || self.m_cost < 8 * self.p_cost
            || self.m_cost > 65_536
            || u64::from(self.m_cost) * u64::from(self.t_cost) > 262_144
        {
            return Err(VaultError::UnsupportedCost);
        }
        Params::new(self.m_cost, self.t_cost, self.p_cost, Some(PRK_LEN))
            .map_err(|_| VaultError::UnsupportedCost)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EncryptedVault {
    pub version: u32,
    pub kdf: String,
    pub m_cost: u32,
    pub t_cost: u32,
    pub p_cost: u32,
    pub salt: String,
    pub token: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mnemonic_token: Option<String>,
}

impl EncryptedVault {
    /// Asks its app for `passcode` stretched for this vault, unless it has.
    #[cfg(feature = "keystore")]
    fn stretched(&self, passcode: &str) -> Result<(), VaultError> {
        let Ok(vault) = ValidatedVault::new(self) else {
            return Ok(());
        };
        assist::stretched(passcode, &vault.salt, vault.params).map(drop)
    }
}

#[derive(Debug, thiserror::Error)]
pub enum VaultError {
    #[error("invalid vault: {0}")]
    InvalidFormat(String),
    #[error("vault derivation cost is unsupported")]
    UnsupportedCost,
    /// This process has not the memory to check a passcode now; no try counted.
    #[error("there is not enough free memory to check the PIN; try again in a moment")]
    NoRoom,
    #[error("another identity encryption operation is in progress; retry shortly")]
    Busy,
    #[error("incorrect passcode or corrupt vault")]
    Auth,
    /// A counted wrong PIN for an identity's own vault.
    #[error("incorrect PIN")]
    WrongPin { misses: u32, wait: Duration },
    /// Not looked at: this much longer first.
    #[error("too many wrong PINs")]
    Wait { misses: u32, wait: Duration },
    #[error("vault io: {0}")]
    Io(String),
    #[error("vault publication may have committed; recovery copies were retained: {0}")]
    RecoveryRequired(String),
    #[error("identity change committed, but private-file cleanup remains pending: {0}")]
    CleanupPending(String),
    #[error("key derivation failed: {0}")]
    Kdf(String),
    #[error("key expansion failed")]
    Hkdf,
}

/// Non-cloneable permit. Acquire before spawn_blocking and move it into the job.
/// Its methods reuse this permit rather than recursively acquiring another one.
#[derive(Debug)]
pub struct VaultJob {
    _private: std::marker::PhantomData<std::cell::Cell<()>>,
}

impl Drop for VaultJob {
    fn drop(&mut self) {
        JOB_ACTIVE.store(false, Ordering::Release);
    }
}

pub fn try_acquire_job() -> Result<VaultJob, VaultError> {
    JOB_ACTIVE
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .map(|_| VaultJob {
            _private: std::marker::PhantomData,
        })
        .map_err(|_| VaultError::Busy)
}

/// A private key on the heap: moving it never leaves a copy, and it is
/// zeroized when dropped.
pub type KeyBox = Box<Zeroizing<[u8; 64]>>;

fn key_box() -> KeyBox {
    Box::new(Zeroizing::new([0; 64]))
}

pub struct UnlockedVault {
    key: KeyBox,
    mnemonic: Option<Zeroizing<String>>,
}
impl UnlockedVault {
    pub fn key(&self) -> &[u8; 64] {
        &self.key
    }
    pub fn mnemonic(&self) -> Option<&str> {
        self.mnemonic.as_deref().map(String::as_str)
    }
}

/// Validated encryption result; construction is private and publication consumes it.
pub struct PreparedProtection {
    id_dir: PathBuf,
    previous: Option<Vec<u8>>,
    unlocked: UnlockedVault,
    bytes: Vec<u8>,
}
pub struct PreparedUnprotection {
    id_dir: PathBuf,
    previous: Vec<u8>,
    unlocked: UnlockedVault,
}
impl PreparedUnprotection {
    /// The private key its PIN opened.
    pub fn key(&self) -> &[u8; 64] {
        self.unlocked.key()
    }
}

struct ValidatedVault {
    params: VaultParams,
    salt: [u8; 16],
    token: Vec<u8>,
    mnemonic: Option<Vec<u8>>,
}

impl ValidatedVault {
    fn new(v: &EncryptedVault) -> Result<Self, VaultError> {
        if v.version != VERSION || v.kdf != "argon2id" {
            return Err(VaultError::InvalidFormat(
                "unsupported version or KDF".into(),
            ));
        }
        let params = VaultParams {
            m_cost: v.m_cost,
            t_cost: v.t_cost,
            p_cost: v.p_cost,
        };
        params.checked()?;
        fn hex_value(text: &str, bytes: usize, field: &str) -> Result<Vec<u8>, VaultError> {
            if text.len() != bytes * 2 || !text.bytes().all(|b| b.is_ascii_hexdigit()) {
                return Err(VaultError::InvalidFormat(format!(
                    "invalid {field} length or encoding"
                )));
            }
            hex::decode(text).map_err(|_| VaultError::InvalidFormat(format!("invalid {field}")))
        }
        // Validate all lengths before decoding any attacker-controlled token.
        if v.salt.len() != 32 || v.token.len() != 256 {
            return Err(VaultError::InvalidFormat(
                "invalid salt or identity token length".into(),
            ));
        }
        if let Some(m) = &v.mnemonic_token {
            let n = m.len() / 2;
            if m.len() % 2 != 0 || !(64..=4096).contains(&n) || (n - 48) % 16 != 0 {
                return Err(VaultError::InvalidFormat(
                    "invalid mnemonic token length".into(),
                ));
            }
        }
        let salt = hex_value(&v.salt, 16, "salt")?
            .try_into()
            .expect("validated salt length");
        let token = hex_value(&v.token, 128, "identity token")?;
        let mnemonic = v
            .mnemonic_token
            .as_ref()
            .map(|m| hex_value(m, m.len() / 2, "mnemonic token"))
            .transpose()?;
        Ok(Self {
            params,
            salt,
            token,
            mnemonic,
        })
    }
}

pub fn validate_passcode(passcode: &str) -> Result<(), VaultError> {
    if passcode.len() > MAX_PASSCODE_BYTES {
        return Err(VaultError::InvalidFormat(
            "passcode exceeds 1024 UTF-8 bytes".into(),
        ));
    }
    Ok(())
}

/// Duplicate-aware JSON entry point for bounded vault and backup documents.
/// Unknown metadata remains allowed, but duplicate properties never overwrite.
pub fn parse_unique_json(bytes: &[u8], maximum: usize) -> Result<serde_json::Value, VaultError> {
    if bytes.len() > maximum {
        return Err(VaultError::InvalidFormat("JSON exceeds size limit".into()));
    }
    struct Unique(serde_json::Value);
    impl<'de> Deserialize<'de> for Unique {
        fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
            struct Visitor;
            impl<'de> serde::de::Visitor<'de> for Visitor {
                type Value = Unique;
                fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                    f.write_str("JSON with unique object properties")
                }
                fn visit_bool<E: serde::de::Error>(self, v: bool) -> Result<Unique, E> {
                    Ok(Unique(v.into()))
                }
                fn visit_i64<E: serde::de::Error>(self, v: i64) -> Result<Unique, E> {
                    Ok(Unique(v.into()))
                }
                fn visit_u64<E: serde::de::Error>(self, v: u64) -> Result<Unique, E> {
                    Ok(Unique(v.into()))
                }
                fn visit_f64<E: serde::de::Error>(self, v: f64) -> Result<Unique, E> {
                    Ok(Unique(
                        serde_json::Number::from_f64(v)
                            .ok_or_else(|| E::custom("invalid number"))?
                            .into(),
                    ))
                }
                fn visit_str<E: serde::de::Error>(self, v: &str) -> Result<Unique, E> {
                    Ok(Unique(v.into()))
                }
                fn visit_string<E: serde::de::Error>(self, v: String) -> Result<Unique, E> {
                    Ok(Unique(v.into()))
                }
                fn visit_unit<E: serde::de::Error>(self) -> Result<Unique, E> {
                    Ok(Unique(serde_json::Value::Null))
                }
                fn visit_none<E: serde::de::Error>(self) -> Result<Unique, E> {
                    self.visit_unit()
                }
                fn visit_seq<A: serde::de::SeqAccess<'de>>(
                    self,
                    mut a: A,
                ) -> Result<Unique, A::Error> {
                    let mut values = Vec::new();
                    while let Some(Unique(v)) = a.next_element()? {
                        values.push(v);
                    }
                    Ok(Unique(values.into()))
                }
                fn visit_map<A: serde::de::MapAccess<'de>>(
                    self,
                    mut a: A,
                ) -> Result<Unique, A::Error> {
                    let mut values = serde_json::Map::new();
                    while let Some(k) = a.next_key::<String>()? {
                        if values.contains_key(&k) {
                            return Err(serde::de::Error::custom("duplicate JSON property"));
                        }
                        let Unique(v) = a.next_value()?;
                        values.insert(k, v);
                    }
                    Ok(Unique(values.into()))
                }
            }
            d.deserialize_any(Visitor)
        }
    }
    serde_json::from_slice::<Unique>(bytes)
        .map(|v| v.0)
        .map_err(|_| VaultError::InvalidFormat("malformed or duplicate JSON properties".into()))
}

fn canonical_info(p: VaultParams, salt: &[u8]) -> Vec<u8> {
    let mut v = format!(
        "ratspeak-vault-v{VERSION}|argon2id|{}|{}|{}|",
        p.m_cost, p.t_cost, p.p_cost
    )
    .into_bytes();
    v.extend_from_slice(salt);
    v
}
/// The memory for one derivation under `p`, held before anything is counted.
fn reserve(passcode: &str, salt: &[u8], p: VaultParams) -> Result<Stretch, VaultError> {
    Stretch::reserve(passcode, salt, p)
}
fn derive_kek(
    passcode: &str,
    salt: &[u8],
    p: VaultParams,
    memory: Stretch,
) -> Result<Zeroizing<[u8; KEK_LEN]>, VaultError> {
    validate_passcode(passcode)?;
    #[cfg(test)]
    KDF_CALLS.with(|count| count.set(count.get() + 1));
    let prk = memory.run(passcode, salt)?;
    let okm = Zeroizing::new(
        hkdf::hkdf_sha256(KEK_LEN, prk.as_ref(), None, Some(&canonical_info(p, salt)))
            .map_err(|_| VaultError::Hkdf)?,
    );
    let mut kek = Zeroizing::new([0u8; KEK_LEN]);
    kek.copy_from_slice(&okm);
    Ok(kek)
}

impl VaultJob {
    pub fn decrypt_identity(
        &self,
        passcode: &str,
        v: &EncryptedVault,
    ) -> Result<UnlockedVault, VaultError> {
        validate_passcode(passcode)?;
        let validated = ValidatedVault::new(v)?;
        let memory = reserve(passcode, &validated.salt, validated.params)?;
        self.open(passcode, validated, memory)
    }
    fn open(
        &self,
        passcode: &str,
        validated: ValidatedVault,
        memory: Stretch,
    ) -> Result<UnlockedVault, VaultError> {
        let kek = derive_kek(passcode, &validated.salt, validated.params, memory)?;
        let pt = Zeroizing::new(
            token::decrypt(&validated.token, kek.as_ref()).map_err(|_| VaultError::Auth)?,
        );
        if pt.len() != 64 {
            return Err(VaultError::InvalidFormat("decrypted key length".into()));
        }
        let mut key = key_box();
        key.copy_from_slice(&pt);
        let mnemonic = match validated.mnemonic {
            Some(blob) => {
                let plain = token::decrypt(&blob, kek.as_ref()).map_err(|_| VaultError::Auth)?;
                Some(Zeroizing::new(String::from_utf8(plain).map_err(|_| {
                    VaultError::InvalidFormat("mnemonic utf8".into())
                })?))
            }
            None => None,
        };
        Ok(UnlockedVault { key, mnemonic })
    }
    /// Open `id_dir`'s vault with a PIN someone entered. The try is counted
    /// on disk before the key derivation and cleared once it succeeds, so
    /// neither a restart nor a kill mid-derivation gives another; a failure
    /// that is not a wrong PIN is not counted.
    pub fn unlock_counted(
        &self,
        id_dir: &Path,
        passcode: &str,
    ) -> Result<UnlockedVault, VaultError> {
        let counter = id_dir.join(PIN_ATTEMPTS_FILE);
        let up = boot::uptime();
        let before = read_misses(&counter)?.at(up);
        if !before.left().is_zero() {
            write_misses(&counter, before)?;
            return Err(VaultError::Wait {
                misses: before.count,
                wait: before.left(),
            });
        }
        let vault = ValidatedVault::new(&read_vault(&id_dir.join("identity.enc"))?)?;
        let memory = reserve(passcode, &vault.salt, vault.params)?;
        let missed = before.missed(up);
        write_misses(&counter, missed)?;
        match self.open(passcode, vault, memory) {
            Ok(unlocked) => {
                if write_misses(&counter, Misses::default()).is_err() {
                    tracing::warn!(
                        reason = "pin_count_not_cleared",
                        "could not clear the wrong-PIN count"
                    );
                }
                Ok(unlocked)
            }
            Err(VaultError::Auth) => Err(VaultError::WrongPin {
                misses: missed.count,
                wait: missed.left(),
            }),
            Err(other) => {
                write_misses(&counter, before)?;
                Err(other)
            }
        }
    }
    pub fn encrypt_identity(
        &self,
        passcode: &str,
        key: &[u8; 64],
        mnemonic: Option<&str>,
    ) -> Result<EncryptedVault, VaultError> {
        self.seal(passcode, key, mnemonic, VaultParams::recommended())
    }
    pub(crate) fn seal(
        &self,
        passcode: &str,
        key: &[u8; 64],
        mnemonic: Option<&str>,
        p: VaultParams,
    ) -> Result<EncryptedVault, VaultError> {
        validate_passcode(passcode)?;
        if mnemonic.is_some_and(|m| m.len() > 4031) {
            return Err(VaultError::InvalidFormat(
                "mnemonic exceeds vault token limit".into(),
            ));
        }
        let salt = assist::salt(passcode, p);
        let kek = derive_kek(passcode, &salt, p, reserve(passcode, &salt, p)?)?;
        let blob = token::encrypt(key, kek.as_ref())
            .map_err(|_| VaultError::InvalidFormat("identity encryption".into()))?;
        let mnemonic_token = mnemonic
            .map(|m| {
                token::encrypt(m.as_bytes(), kek.as_ref())
                    .map(hex::encode)
                    .map_err(|_| VaultError::InvalidFormat("mnemonic encryption".into()))
            })
            .transpose()?;
        let v = EncryptedVault {
            version: VERSION,
            kdf: "argon2id".into(),
            m_cost: p.m_cost,
            t_cost: p.t_cost,
            p_cost: p.p_cost,
            salt: hex::encode(salt),
            token: hex::encode(blob),
            mnemonic_token,
        };
        ValidatedVault::new(&v)?;
        Ok(v)
    }
    /// Stores `mnemonic` as `id_dir`'s plaintext recovery phrase and reads it
    /// back; a passcode identity keeps its phrase in its vault instead.
    pub fn store_plaintext_seed(&self, id_dir: &Path, mnemonic: &str) -> Result<(), VaultError> {
        if id_dir.join("identity.hwid").exists() {
            return Err(VaultError::InvalidFormat(
                "hardware identity has no stored phrase".into(),
            ));
        }
        if id_dir.join("identity.enc").exists() {
            return Ok(());
        }
        write_seed_file(&id_dir.join(SEED_FILE), mnemonic.trim())
    }
    pub fn reveal_mnemonic(
        &self,
        id_dir: &Path,
        passcode: Option<&str>,
    ) -> Result<Zeroizing<String>, VaultError> {
        if id_dir.join("identity.hwid").exists() {
            return Err(VaultError::InvalidFormat(
                "hardware identity has no stored recovery phrase".into(),
            ));
        }
        self.stored_mnemonic(id_dir, passcode)?
            .ok_or_else(|| VaultError::InvalidFormat("no recovery phrase stored".into()))
    }
    /// The identity's recovery phrase; `None` when it has none (a hardware
    /// identity, or one made from an imported key).
    pub fn stored_mnemonic(
        &self,
        id_dir: &Path,
        passcode: Option<&str>,
    ) -> Result<Option<Zeroizing<String>>, VaultError> {
        if id_dir.join("identity.hwid").exists() {
            return Ok(None);
        }
        if id_dir.join("identity.enc").exists() {
            let pc =
                passcode.ok_or_else(|| VaultError::InvalidFormat("passcode required".into()))?;
            return Ok(self.unlock_counted(id_dir, pc)?.mnemonic);
        }
        read_seed(&id_dir.join(SEED_FILE))
    }
    pub fn prepare_protection(
        &self,
        id_dir: &Path,
        passcode: &str,
        current: Option<&str>,
    ) -> Result<PreparedProtection, VaultError> {
        validate_passcode(passcode)?;
        if passcode.chars().count() < 6 {
            return Err(VaultError::InvalidFormat(
                "passcode must be at least 6 characters".into(),
            ));
        }
        if id_dir.join("identity.hwid").exists() {
            return Err(VaultError::InvalidFormat(
                "hardware identity is unlocked with its PIN, not a passcode".into(),
            ));
        }
        let enc = id_dir.join("identity.enc");
        let previous = read_file_bounded(&enc, MAX_VAULT_JSON_BYTES).map_err(io_error)?;
        let unlocked = if previous.is_some() {
            self.unlock_counted(
                id_dir,
                current.ok_or_else(|| {
                    VaultError::InvalidFormat("current passcode required to change".into())
                })?,
            )?
        } else {
            UnlockedVault {
                key: read_plain_identity_key(&id_dir.join("identity"))?,
                mnemonic: read_seed(&id_dir.join(SEED_FILE))?,
            }
        };
        let v = self.encrypt_identity(passcode, unlocked.key(), unlocked.mnemonic())?;
        let bytes = encode_vault(&v)?;
        // Verify both secrets once before the short publication phase. The strict
        // backend subsequently verifies that this exact encrypted image is stored.
        let decoded = self.decrypt_identity(passcode, &v)?;
        if decoded.key() != unlocked.key() || decoded.mnemonic() != unlocked.mnemonic() {
            return Err(VaultError::InvalidFormat(
                "vault candidate verification failed".into(),
            ));
        }
        Ok(PreparedProtection {
            id_dir: id_dir.to_path_buf(),
            previous,
            unlocked,
            bytes,
        })
    }
    pub fn commit_protection(&self, prepared: PreparedProtection) -> Result<(), VaultError> {
        let PreparedProtection {
            id_dir,
            previous,
            unlocked,
            bytes,
        } = prepared;
        let enc = id_dir.join("identity.enc");
        let id = id_dir.join("identity");
        let seed = id_dir.join(SEED_FILE);
        if read_file_bounded(&enc, MAX_VAULT_JSON_BYTES).map_err(io_error)? != previous {
            return Err(VaultError::InvalidFormat(
                "identity changed during vault preparation".into(),
            ));
        }
        if previous.is_none()
            && (read_plain_identity_key(&id)?[..] != unlocked.key()[..]
                || read_seed(&seed)?.as_deref().map(String::as_str) != unlocked.mnemonic())
        {
            return Err(VaultError::InvalidFormat(
                "identity changed during vault preparation".into(),
            ));
        }
        let candidate = private_sibling(&enc, "candidate");
        transition_checkpoint("before_candidate", false)?;
        strict_write(&candidate, &bytes)?;
        transition_checkpoint("after_candidate", false)?;
        let backup = if let Some(old) = previous {
            let path = private_sibling(&enc, "previous");
            strict_write(&path, &old)?;
            Some(path)
        } else {
            None
        };
        // Never remove a live replacement on failure. Candidate and backup remain
        // recoverable through any ambiguous publication or cleanup result.
        transition_checkpoint("after_backup", false)?;
        let witness = strict_write(&enc, &bytes)?;
        transition_checkpoint("after_publish", true)?;
        cleanup(&id, &witness)?;
        transition_checkpoint("after_plaintext_cleanup", true)?;
        cleanup(&seed, &witness)?;
        transition_checkpoint("after_seed_cleanup", true)?;
        cleanup(&candidate, &witness)?;
        transition_checkpoint("before_backup_cleanup", true)?;
        if let Some(path) = backup {
            cleanup(&path, &witness)?;
        }
        Ok(())
    }
    pub fn protect_identity(
        &self,
        id_dir: &Path,
        passcode: &str,
        current: Option<&str>,
    ) -> Result<(), VaultError> {
        self.commit_protection(self.prepare_protection(id_dir, passcode, current)?)
    }
    pub fn prepare_unprotection(
        &self,
        id_dir: &Path,
        passcode: &str,
    ) -> Result<PreparedUnprotection, VaultError> {
        let enc = id_dir.join("identity.enc");
        let previous = read_file_bounded(&enc, MAX_VAULT_JSON_BYTES)
            .map_err(io_error)?
            .ok_or_else(|| {
                VaultError::InvalidFormat("identity is not passcode-protected".into())
            })?;
        let unlocked = self.unlock_counted(id_dir, passcode)?;
        Ok(PreparedUnprotection {
            id_dir: id_dir.to_path_buf(),
            previous,
            unlocked,
        })
    }
    pub fn commit_unprotection(&self, prepared: PreparedUnprotection) -> Result<(), VaultError> {
        let PreparedUnprotection {
            id_dir,
            previous,
            unlocked,
        } = prepared;
        let enc = id_dir.join("identity.enc");
        let id = id_dir.join("identity");
        let seed = id_dir.join(SEED_FILE);
        if read_file_bounded(&enc, MAX_VAULT_JSON_BYTES)
            .map_err(io_error)?
            .as_deref()
            != Some(previous.as_slice())
        {
            return Err(VaultError::InvalidFormat(
                "identity changed during vault preparation".into(),
            ));
        }
        transition_checkpoint("before_unprotect_key", false)?;
        let witness = write_secret(&id, unlocked.key())?;
        transition_checkpoint("after_unprotect_key", false)?;
        if read_plain_identity_key(&id)?[..] != unlocked.key()[..] {
            return Err(VaultError::RecoveryRequired(
                "plaintext identity verification failed".into(),
            ));
        }
        if let Some(m) = unlocked.mnemonic() {
            write_seed_file(&seed, m)?;
        } else {
            cleanup(&seed, &witness)?;
        }
        transition_checkpoint("after_unprotect_seed", false)?;
        cleanup(&enc, &witness)?;
        transition_checkpoint("after_unprotect_vault_cleanup", true)
    }
    pub fn unprotect_identity(&self, id_dir: &Path, passcode: &str) -> Result<(), VaultError> {
        self.commit_unprotection(self.prepare_unprotection(id_dir, passcode)?)
    }
}

pub fn encrypt_key(passcode: &str, key: &[u8; 64]) -> Result<EncryptedVault, VaultError> {
    encrypt_identity(passcode, key, None)
}
pub fn encrypt_identity(
    passcode: &str,
    key: &[u8; 64],
    mnemonic: Option<&str>,
) -> Result<EncryptedVault, VaultError> {
    try_acquire_job()?.encrypt_identity(passcode, key, mnemonic)
}
pub fn decrypt_identity(passcode: &str, v: &EncryptedVault) -> Result<UnlockedVault, VaultError> {
    try_acquire_job()?.decrypt_identity(passcode, v)
}
pub fn decrypt_key(passcode: &str, v: &EncryptedVault) -> Result<KeyBox, VaultError> {
    Ok(decrypt_identity(passcode, v)?.key)
}
pub fn decrypt_mnemonic(
    passcode: &str,
    v: &EncryptedVault,
) -> Result<Option<Zeroizing<String>>, VaultError> {
    Ok(decrypt_identity(passcode, v)?.mnemonic)
}
pub fn protect_identity(
    id_dir: &Path,
    passcode: &str,
    current: Option<&str>,
) -> Result<(), VaultError> {
    try_acquire_job()?.protect_identity(id_dir, passcode, current)
}
pub fn unprotect_identity(id_dir: &Path, passcode: &str) -> Result<(), VaultError> {
    try_acquire_job()?.unprotect_identity(id_dir, passcode)
}
pub fn reveal_mnemonic(
    id_dir: &Path,
    passcode: Option<&str>,
) -> Result<Zeroizing<String>, VaultError> {
    try_acquire_job()?.reveal_mnemonic(id_dir, passcode)
}

fn io_error(e: std::io::Error) -> VaultError {
    VaultError::Io(e.to_string())
}
fn private_sibling(path: &Path, kind: &str) -> PathBuf {
    path.with_extension(format!("enc.{kind}-{}", uuid::Uuid::new_v4()))
}
fn strict_write(path: &Path, bytes: &[u8]) -> Result<DurableFileReceipt, VaultError> {
    durable_write(path, bytes).map_err(|e| match e.phase {
        rns_identity::persistence::DurableCommitPhase::NotCommitted => {
            VaultError::Io(e.to_string())
        }
        rns_identity::persistence::DurableCommitPhase::CommitUncertain => {
            VaultError::RecoveryRequired(e.to_string())
        }
    })
}
/// [`strict_write`], sealed where the profile has a key.
fn write_secret(path: &Path, bytes: &[u8]) -> Result<DurableFileReceipt, VaultError> {
    strict_write(path, &stored::sealed_for(path, bytes).map_err(io_error)?)
}
/// Keep `identity`'s private key at `path`.
pub fn write_identity_key(path: &Path, identity: &Identity) -> Result<(), VaultError> {
    let key = identity
        .get_private_key()
        .ok_or_else(|| VaultError::InvalidFormat("identity has no private key".into()))?;
    write_secret(path, &key[..]).map(drop)
}
/// The identity whose private key is kept at `path`.
pub fn read_identity(path: &Path) -> Result<Identity, VaultError> {
    Identity::from_private_key(&read_plain_identity_key(path)?[..])
        .map_err(|_| VaultError::InvalidFormat("private identity".into()))
}
/// Seal the key and phrase in `id_dir` that are still plain.
pub fn seal_identity(id_dir: &Path) -> Result<(), VaultError> {
    for (file, max) in [("identity", PRIVATE_KEY_BYTES), (SEED_FILE, MAX_SEED_BYTES)] {
        stored::seal_small(&id_dir.join(file), max).map_err(io_error)?;
    }
    Ok(())
}
/// Seal the private key at `path`, if it is there and plain.
pub fn seal_identity_key(path: &Path) -> Result<(), VaultError> {
    stored::seal_small(path, PRIVATE_KEY_BYTES)
        .map(drop)
        .map_err(io_error)
}
fn cleanup(path: &Path, witness: &DurableFileReceipt) -> Result<(), VaultError> {
    durable_remove(path, witness)
        .map(|_| ())
        .map_err(|e| VaultError::CleanupPending(e.to_string()))
}
fn encode_vault(v: &EncryptedVault) -> Result<Vec<u8>, VaultError> {
    ValidatedVault::new(v)?;
    let bytes =
        serde_json::to_vec_pretty(v).map_err(|_| VaultError::InvalidFormat("vault JSON".into()))?;
    if bytes.len() > MAX_VAULT_JSON_BYTES {
        return Err(VaultError::InvalidFormat("vault JSON size".into()));
    }
    Ok(bytes)
}
pub fn write_vault(path: &Path, v: &EncryptedVault) -> Result<(), VaultError> {
    strict_write(path, &encode_vault(v)?).map(|_| ())
}
pub fn read_vault(path: &Path) -> Result<EncryptedVault, VaultError> {
    let bytes = read_file_bounded(path, MAX_VAULT_JSON_BYTES)
        .map_err(io_error)?
        .ok_or_else(|| VaultError::Io("vault not found".into()))?;
    let value = parse_unique_json(&bytes, MAX_VAULT_JSON_BYTES)?;
    let v: EncryptedVault = serde_json::from_value(value)
        .map_err(|_| VaultError::InvalidFormat("vault properties".into()))?;
    ValidatedVault::new(&v)?;
    Ok(v)
}
pub fn read_plain_identity_key(path: &Path) -> Result<KeyBox, VaultError> {
    let bytes = stored::read_small(path, PRIVATE_KEY_BYTES)
        .map_err(io_error)?
        .ok_or_else(|| VaultError::Io("identity not found".into()))?;
    if bytes.len() != PRIVATE_KEY_BYTES {
        return Err(VaultError::InvalidFormat(
            "private identity must be exactly 64 bytes".into(),
        ));
    }
    let mut key = key_box();
    key.copy_from_slice(&bytes);
    Identity::from_private_key(&key[..])
        .map_err(|_| VaultError::InvalidFormat("private identity".into()))?;
    Ok(key)
}
fn read_seed(path: &Path) -> Result<Option<Zeroizing<String>>, VaultError> {
    stored::read_small(path, MAX_SEED_BYTES)
        .map_err(io_error)?
        .map(|bytes| {
            let phrase = std::str::from_utf8(&bytes)
                .map_err(|_| VaultError::InvalidFormat("seed utf8".into()))?;
            Ok(Zeroizing::new(phrase.trim().to_string()))
        })
        .transpose()
}
fn write_seed_file(path: &Path, phrase: &str) -> Result<(), VaultError> {
    if phrase.len() > MAX_SEED_BYTES {
        return Err(VaultError::InvalidFormat("seed exceeds size limit".into()));
    }
    write_secret(path, phrase.as_bytes())?;
    if read_seed(path)?.as_deref().map(String::as_str) != Some(phrase.trim()) {
        return Err(VaultError::RecoveryRequired(
            "seed verification failed".into(),
        ));
    }
    Ok(())
}
/// Wrong PINs counted so far. A bare number is an earlier release's, which
/// erased after ten: nobody updates into a wait, and nobody starts over.
fn read_misses(path: &Path) -> Result<Misses, VaultError> {
    let Some(bytes) = read_file_bounded(path, 1024).map_err(io_error)? else {
        return Ok(Misses::default());
    };
    Ok(Misses::from_bytes(&bytes).unwrap_or_else(|| {
        let earlier = std::str::from_utf8(&bytes)
            .ok()
            .and_then(|text| text.trim().parse::<u32>().ok());
        Misses::of(earlier.unwrap_or(2).min(2))
    }))
}
fn write_misses(path: &Path, misses: Misses) -> Result<(), VaultError> {
    strict_write(path, &misses.to_bytes()).map(drop)
}
pub fn store_plaintext_seed(id_dir: &Path, mnemonic: &str) -> Result<(), VaultError> {
    try_acquire_job()?.store_plaintext_seed(id_dir, mnemonic)
}
pub fn has_stored_mnemonic(id_dir: &Path) -> bool {
    let enc = id_dir.join("identity.enc");
    if enc.exists() {
        return read_vault(&enc)
            .map(|v| v.mnemonic_token.is_some())
            .unwrap_or(false);
    }
    read_seed(&id_dir.join(SEED_FILE)).ok().flatten().is_some()
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    pub(crate) static TEST_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

    // Cheap params so tests run fast (real defaults are memory-hard).
    fn fast() -> VaultParams {
        VaultParams {
            m_cost: 8 * 1024,
            t_cost: 1,
            p_cost: 1,
        }
    }

    fn encrypt_with(passcode: &str, key: &[u8; 64], p: VaultParams) -> EncryptedVault {
        encrypt_with_mnemonic(passcode, key, None, p)
    }

    pub(crate) fn encrypt_with_mnemonic(
        passcode: &str,
        key: &[u8; 64],
        mnemonic: Option<&str>,
        p: VaultParams,
    ) -> EncryptedVault {
        let salt = rns_crypto::random::random_16();
        let kek = derive_kek(passcode, &salt, p, reserve(passcode, &salt, p).unwrap()).unwrap();
        let blob = token::encrypt(key, kek.as_ref()).unwrap();
        let mnemonic_token =
            mnemonic.map(|m| hex::encode(token::encrypt(m.as_bytes(), kek.as_ref()).unwrap()));
        EncryptedVault {
            version: VERSION,
            kdf: "argon2id".into(),
            m_cost: p.m_cost,
            t_cost: p.t_cost,
            p_cost: p.p_cost,
            salt: hex::encode(salt),
            token: hex::encode(blob),
            mnemonic_token,
        }
    }

    #[test]
    fn roundtrip() {
        let _serial = TEST_LOCK.blocking_lock();
        let key = [7u8; 64];
        let v = encrypt_with("correct horse battery", &key, fast());
        let out = decrypt_key("correct horse battery", &v).unwrap();
        assert_eq!(**out, key);
    }

    #[test]
    fn wrong_passcode_fails() {
        let _serial = TEST_LOCK.blocking_lock();
        let v = encrypt_with("right-passcode", &[3u8; 64], fast());
        assert!(matches!(
            decrypt_key("wrong-passcode", &v),
            Err(VaultError::Auth)
        ));
    }

    fn sealed_identity(passcode: &str) -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        let v = encrypt_with_mnemonic(passcode, &[5u8; 64], Some("phrase"), fast());
        write_vault(&dir.path().join("identity.enc"), &v).unwrap();
        dir
    }

    #[test]
    fn wrong_pins_count_on_disk_and_the_third_waits() {
        let _serial = TEST_LOCK.blocking_lock();
        let dir = sealed_identity("right-pin");
        for (misses, wait) in [(1, 0), (2, 0), (3, 600)] {
            // A fresh job each time, as after a restart: only the file counts.
            let result = try_acquire_job()
                .unwrap()
                .unlock_counted(dir.path(), "wrong-pin");
            assert!(
                matches!(result, Err(VaultError::WrongPin { misses: m, wait: w })
                    if m == misses && w.as_secs() == wait),
                "{misses}"
            );
        }
        let job = try_acquire_job().unwrap();
        let before = KDF_CALLS.with(|calls| calls.get());
        assert!(matches!(
            job.unlock_counted(dir.path(), "right-pin"),
            Err(VaultError::Wait { misses: 3, .. })
        ));
        assert_eq!(KDF_CALLS.with(|calls| calls.get()), before);
    }

    #[test]
    fn an_earlier_releases_count_carries_over_as_two_at_most() {
        let _serial = TEST_LOCK.blocking_lock();
        for (earlier, first) in [("1", 2), ("9", 3), ("not a count", 3)] {
            let dir = sealed_identity("right-pin");
            std::fs::write(dir.path().join(PIN_ATTEMPTS_FILE), earlier).unwrap();
            let job = try_acquire_job().unwrap();
            assert!(matches!(
                job.unlock_counted(dir.path(), "wrong-pin"),
                Err(VaultError::WrongPin { misses, .. }) if misses == first
            ));
        }
        let dir = sealed_identity("right-pin");
        std::fs::write(dir.path().join(PIN_ATTEMPTS_FILE), "9").unwrap();
        let job = try_acquire_job().unwrap();
        let unlocked = job.unlock_counted(dir.path(), "right-pin").unwrap();
        assert_eq!(unlocked.mnemonic(), Some("phrase"));
        assert!(matches!(
            job.unlock_counted(dir.path(), "wrong-pin"),
            Err(VaultError::WrongPin { misses: 1, .. })
        ));
    }

    #[test]
    fn every_pin_entry_on_an_identity_is_counted() {
        let _serial = TEST_LOCK.blocking_lock();
        let dir = sealed_identity("right-pin");
        let job = try_acquire_job().unwrap();
        assert!(matches!(
            job.reveal_mnemonic(dir.path(), Some("wrong-pin")),
            Err(VaultError::WrongPin { misses: 1, .. })
        ));
        assert!(matches!(
            job.prepare_protection(dir.path(), "new-pin-1", Some("wrong-pin")),
            Err(VaultError::WrongPin { misses: 2, .. })
        ));
        assert!(matches!(
            job.prepare_unprotection(dir.path(), "wrong-pin"),
            Err(VaultError::WrongPin { misses: 3, .. })
        ));
    }

    #[test]
    fn a_failure_that_is_not_a_wrong_pin_is_not_counted() {
        let _serial = TEST_LOCK.blocking_lock();
        let dir = sealed_identity("right-pin");
        let job = try_acquire_job().unwrap();
        assert!(matches!(
            job.unlock_counted(dir.path(), &"x".repeat(MAX_PASSCODE_BYTES + 1)),
            Err(VaultError::InvalidFormat(_))
        ));
        assert!(matches!(
            job.unlock_counted(dir.path(), "wrong-pin"),
            Err(VaultError::WrongPin { misses: 1, .. })
        ));
    }

    #[test]
    fn param_tamper_fails() {
        let _serial = TEST_LOCK.blocking_lock();
        // Downgrading the stored params must not yield a usable KEK, even with the
        // correct passcode (proves params are bound to the KEK).
        let v = encrypt_with("pw", &[9u8; 64], fast());
        let mut tampered = v.clone();
        tampered.t_cost = v.t_cost + 1; // valid but different
        assert!(matches!(
            decrypt_key("pw", &tampered),
            Err(VaultError::Auth)
        ));
        let mut tampered2 = v.clone();
        tampered2.m_cost = v.m_cost * 2;
        assert!(matches!(
            decrypt_key("pw", &tampered2),
            Err(VaultError::Auth)
        ));
    }

    const PHRASE: &str = "abandon abandon abandon abandon abandon abandon abandon abandon abandon \
         abandon abandon abandon abandon abandon abandon abandon abandon abandon \
         abandon abandon abandon abandon abandon art";

    #[test]
    fn mnemonic_roundtrip() {
        let _serial = TEST_LOCK.blocking_lock();
        let v = encrypt_with_mnemonic("pw", &[5u8; 64], Some(PHRASE), fast());
        let out = decrypt_mnemonic("pw", &v).unwrap().unwrap();
        assert_eq!(out.as_str(), PHRASE);
        // The key still decrypts independently.
        assert_eq!(**decrypt_key("pw", &v).unwrap(), [5u8; 64]);
    }

    #[test]
    fn mnemonic_absent_is_none() {
        let _serial = TEST_LOCK.blocking_lock();
        let v = encrypt_with("pw", &[5u8; 64], fast());
        assert!(decrypt_mnemonic("pw", &v).unwrap().is_none());
    }

    #[test]
    fn mnemonic_wrong_passcode_fails() {
        let _serial = TEST_LOCK.blocking_lock();
        let v = encrypt_with_mnemonic("right", &[5u8; 64], Some(PHRASE), fast());
        assert!(matches!(
            decrypt_mnemonic("wrong", &v),
            Err(VaultError::Auth)
        ));
    }

    #[test]
    fn corrupt_blob_fails() {
        let _serial = TEST_LOCK.blocking_lock();
        let v = encrypt_with("pw", &[1u8; 64], fast());
        let mut t = v.clone();
        // flip a byte in the ciphertext
        let mut blob = hex::decode(&t.token).unwrap();
        let n = blob.len();
        blob[n / 2] ^= 0xFF;
        t.token = hex::encode(blob);
        assert!(matches!(decrypt_key("pw", &t), Err(VaultError::Auth)));
    }

    fn temp_id_dir(tag: &str) -> std::path::PathBuf {
        tempfile::Builder::new()
            .prefix(&format!("ratspeak-vault-{tag}-"))
            .tempdir()
            .unwrap()
            .keep()
    }

    // A passcode-protected identity must reveal from the vault even if a stale
    // plaintext `.seed` survives the verify-before-delete window: the vault is
    // authoritative, so reveal honors the passcode and never leaks the decoy seed.
    #[test]
    fn reveal_prefers_vault_over_stale_seed() {
        let _serial = TEST_LOCK.blocking_lock();
        let dir = temp_id_dir("reveal");
        let v = encrypt_with_mnemonic("pw", &[1u8; 64], Some(PHRASE), fast());
        write_vault(&dir.join("identity.enc"), &v).unwrap();
        std::fs::write(dir.join(SEED_FILE), b"decoy decoy decoy").unwrap();

        assert!(reveal_mnemonic(&dir, None).is_err()); // .enc wins → passcode required
        assert_eq!(reveal_mnemonic(&dir, Some("pw")).unwrap().as_str(), PHRASE);

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn reveal_reads_plaintext_seed_when_unprotected() {
        let _serial = TEST_LOCK.blocking_lock();
        let dir = temp_id_dir("seed");
        std::fs::write(dir.join(SEED_FILE), PHRASE.as_bytes()).unwrap();
        assert!(has_stored_mnemonic(&dir));
        assert_eq!(reveal_mnemonic(&dir, None).unwrap().as_str(), PHRASE);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[cfg(unix)]
    #[test]
    fn secret_files_are_created_0600() {
        let _serial = TEST_LOCK.blocking_lock();
        use std::os::unix::fs::PermissionsExt;

        let dir = temp_id_dir("mode");
        let v = encrypt_with_mnemonic("pw", &[7u8; 64], Some(PHRASE), fast());
        let enc_path = dir.join("identity.enc");
        write_vault(&enc_path, &v).unwrap();
        write_seed_file(&dir.join(SEED_FILE), PHRASE).unwrap();

        let enc_mode = std::fs::metadata(&enc_path).unwrap().permissions().mode() & 0o777;
        let seed_mode = std::fs::metadata(dir.join(SEED_FILE))
            .unwrap()
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(enc_mode, 0o600);
        assert_eq!(seed_mode, 0o600);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn vault_validation_rejects_work_before_derivation() {
        let _serial = TEST_LOCK.blocking_lock();
        let v = encrypt_with("pw", &[1; 64], fast());
        let mut cases = Vec::new();
        for (m, t, p) in [
            (0, 1, 1),
            (7, 1, 1),
            (65_537, 1, 1),
            (65_536, 5, 1),
            (8192, 0, 1),
            (8192, 9, 1),
            (8192, 1, 0),
            (8192, 1, 5),
        ] {
            let mut x = v.clone();
            x.m_cost = m;
            x.t_cost = t;
            x.p_cost = p;
            cases.push(x);
        }
        for n in [0, 30, 31, 33, 34] {
            let mut x = v.clone();
            x.salt = "a".repeat(n);
            cases.push(x);
        }
        for n in [0, 254, 255, 257, 258] {
            let mut x = v.clone();
            x.token = "a".repeat(n);
            cases.push(x);
        }
        for n in [0, 63, 65, 4097] {
            let mut x = v.clone();
            x.mnemonic_token = Some("a".repeat(n * 2));
            cases.push(x);
        }
        let mut bad = v.clone();
        bad.version = 2;
        cases.push(bad);
        let mut bad = v.clone();
        bad.kdf = "different".into();
        cases.push(bad);
        let mut bad = v.clone();
        bad.token.replace_range(..1, "z");
        cases.push(bad);
        KDF_CALLS.with(|c| c.set(0));
        for x in cases {
            assert!(decrypt_identity("pw", &x).is_err());
        }
        assert!(decrypt_identity(&"a".repeat(MAX_PASSCODE_BYTES + 1), &v).is_err());
        assert_eq!(KDF_CALLS.with(|c| c.get()), 0);
        // A missing mnemonic cannot bypass validation or authentication.
        let mut bad = v.clone();
        bad.m_cost = u32::MAX;
        assert!(matches!(
            decrypt_mnemonic("pw", &bad),
            Err(VaultError::UnsupportedCost)
        ));
        assert!(matches!(
            decrypt_mnemonic("wrong", &v),
            Err(VaultError::Auth)
        ));
    }

    #[test]
    fn vault_cost_boundaries_and_single_unlock_derivation() {
        let _serial = TEST_LOCK.blocking_lock();
        for p in [1, 2, 3, 4] {
            assert!(
                VaultParams {
                    m_cost: 8 * p,
                    t_cost: 1,
                    p_cost: p
                }
                .checked()
                .is_ok()
            );
            assert!(
                VaultParams {
                    m_cost: 8 * p - 1,
                    t_cost: 1,
                    p_cost: p
                }
                .checked()
                .is_err()
            );
        }
        assert!(
            VaultParams {
                m_cost: 65_536,
                t_cost: 4,
                p_cost: 4
            }
            .checked()
            .is_ok()
        );
        assert!(
            VaultParams {
                m_cost: 32_768,
                t_cost: 8,
                p_cost: 1
            }
            .checked()
            .is_ok()
        );
        let v = encrypt_with_mnemonic("pw", &[3; 64], Some(PHRASE), fast());
        KDF_CALLS.with(|c| c.set(0));
        let u = decrypt_identity("pw", &v).unwrap();
        assert_eq!(u.key(), &[3; 64]);
        assert_eq!(u.mnemonic(), Some(PHRASE));
        assert_eq!(KDF_CALLS.with(|c| c.get()), 1);
    }

    #[test]
    fn vault_json_and_file_boundaries_are_enforced() {
        let _serial = TEST_LOCK.blocking_lock();
        assert!(parse_unique_json(br#"{"x":1,"x":2}"#, MAX_VAULT_JSON_BYTES).is_err());
        assert!(parse_unique_json(br#"{"metadata":{"x":1,"x":2}}"#, MAX_VAULT_JSON_BYTES).is_err());
        assert!(parse_unique_json(br#"{"metadata":{"x":1}}"#, MAX_VAULT_JSON_BYTES).is_ok());
        let dir = tempfile::tempdir().unwrap();
        let enc = dir.path().join("identity.enc");
        std::fs::write(&enc, vec![b' '; MAX_VAULT_JSON_BYTES + 1]).unwrap();
        assert!(read_vault(&enc).is_err());
        assert!(!has_stored_mnemonic(dir.path()));
        std::fs::remove_file(&enc).unwrap();
        std::fs::write(dir.path().join(SEED_FILE), vec![b'x'; MAX_SEED_BYTES + 1]).unwrap();
        assert!(!has_stored_mnemonic(dir.path()));
        assert!(reveal_mnemonic(dir.path(), None).is_err());
        let id = dir.path().join("identity");
        std::fs::write(&id, [0u8; 65]).unwrap();
        assert!(read_plain_identity_key(&id).is_err());
        std::fs::write(&id, [0u8; 64]).unwrap();
        assert!(read_plain_identity_key(&id).is_ok());
    }

    #[test]
    fn vault_public_guard_is_nonqueueing_and_covers_every_operation() {
        let _serial = TEST_LOCK.blocking_lock();
        let v = encrypt_with("pw", &[9; 64], fast());
        let job = try_acquire_job().unwrap();
        assert!(matches!(try_acquire_job(), Err(VaultError::Busy)));
        assert!(matches!(decrypt_key("pw", &v), Err(VaultError::Busy)));
        assert!(matches!(decrypt_mnemonic("pw", &v), Err(VaultError::Busy)));
        assert!(matches!(encrypt_key("pw", &[9; 64]), Err(VaultError::Busy)));
        assert_eq!(job.decrypt_identity("pw", &v).unwrap().key(), &[9; 64]);
        drop(job);
        assert!(try_acquire_job().is_ok());
    }

    #[tokio::test(flavor = "current_thread")]
    async fn vault_cancelled_waiter_does_not_release_running_job() {
        let _serial = TEST_LOCK.lock().await;
        let job = try_acquire_job().unwrap();
        let (started_tx, started_rx) = tokio::sync::oneshot::channel();
        let (release_tx, release_rx) = std::sync::mpsc::channel();
        let task = tokio::task::spawn_blocking(move || {
            let _job = job;
            started_tx.send(()).unwrap();
            release_rx.recv().unwrap();
        });
        started_rx.await.unwrap();
        task.abort();
        tokio::time::sleep(std::time::Duration::from_millis(1)).await;
        assert!(matches!(try_acquire_job(), Err(VaultError::Busy)));
        release_tx.send(()).unwrap();
        let _ = task.await;
        assert!(try_acquire_job().is_ok());
    }

    #[tokio::test(flavor = "current_thread")]
    async fn vault_normal_derivation_keeps_async_executor_responsive() {
        let _serial = TEST_LOCK.lock().await;
        let job = try_acquire_job().unwrap();
        let (started_tx, started_rx) = tokio::sync::oneshot::channel();
        let task = tokio::task::spawn_blocking(move || {
            started_tx.send(()).unwrap();
            job.encrypt_identity("normal-passcode", &[1; 64], None)
        });
        started_rx.await.unwrap();
        tokio::time::timeout(
            std::time::Duration::from_millis(100),
            tokio::task::yield_now(),
        )
        .await
        .unwrap();
        assert!(task.await.unwrap().is_ok());
    }

    #[test]
    fn vault_transition_faults_retain_key_and_phrase() {
        let _serial = TEST_LOCK.blocking_lock();
        for stage in [
            "before_candidate",
            "after_candidate",
            "after_backup",
            "after_publish",
            "after_plaintext_cleanup",
            "after_seed_cleanup",
            "before_backup_cleanup",
        ] {
            let dir = tempfile::tempdir().unwrap();
            let old = encrypt_with_mnemonic("old-passcode", &[7; 64], Some(PHRASE), fast());
            write_vault(&dir.path().join("identity.enc"), &old).unwrap();
            let job = try_acquire_job().unwrap();
            let prepared = job
                .prepare_protection(dir.path(), "new-passcode", Some("old-passcode"))
                .unwrap();
            FAIL_STAGE.with(|s| s.set(Some(stage)));
            assert!(job.commit_protection(prepared).is_err());
            FAIL_STAGE.with(|s| s.set(None));
            let mut recovered = false;
            for entry in std::fs::read_dir(dir.path()).unwrap().flatten() {
                if let Ok(v) = read_vault(&entry.path()) {
                    for pass in ["old-passcode", "new-passcode"] {
                        if let Ok(u) = job.decrypt_identity(pass, &v) {
                            assert_eq!(u.key(), &[7; 64]);
                            assert_eq!(u.mnemonic(), Some(PHRASE));
                            recovered = true;
                        }
                    }
                }
            }
            assert!(recovered, "lost identity at {stage}");
        }
    }

    #[test]
    fn vault_prepared_transition_rejects_changed_identity() {
        let _serial = TEST_LOCK.blocking_lock();
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("identity");
        std::fs::write(&path, [1u8; 64]).unwrap();
        let job = try_acquire_job().unwrap();
        let prepared = job
            .prepare_protection(dir.path(), "new-passcode", None)
            .unwrap();
        std::fs::write(&path, [2u8; 64]).unwrap();
        assert!(job.commit_protection(prepared).is_err());
        assert_eq!(std::fs::read(&path).unwrap(), [2u8; 64]);
        assert!(!dir.path().join("identity.enc").exists());
    }

    #[test]
    fn a_passcode_needs_six_characters_not_six_bytes() {
        let _serial = TEST_LOCK.blocking_lock();
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("identity"), [1u8; 64]).unwrap();
        let job = try_acquire_job().unwrap();
        assert!(job.prepare_protection(dir.path(), "🔒🔒", None).is_err());
        assert!(job.prepare_protection(dir.path(), "ééééé", None).is_err());
        assert!(job.prepare_protection(dir.path(), "éééééé", None).is_ok());
    }

    #[test]
    fn vault_unprotect_faults_keep_a_verified_identity() {
        let _serial = TEST_LOCK.blocking_lock();
        for stage in [
            "before_unprotect_key",
            "after_unprotect_key",
            "after_unprotect_seed",
            "after_unprotect_vault_cleanup",
        ] {
            let dir = tempfile::tempdir().unwrap();
            let enc = dir.path().join("identity.enc");
            let old = encrypt_with_mnemonic("old-passcode", &[7; 64], Some(PHRASE), fast());
            write_vault(&enc, &old).unwrap();
            let job = try_acquire_job().unwrap();
            let prepared = job
                .prepare_unprotection(dir.path(), "old-passcode")
                .unwrap();
            FAIL_STAGE.with(|s| s.set(Some(stage)));
            assert!(job.commit_unprotection(prepared).is_err());
            FAIL_STAGE.with(|s| s.set(None));
            if enc.exists() {
                let u = job
                    .decrypt_identity("old-passcode", &read_vault(&enc).unwrap())
                    .unwrap();
                assert_eq!(u.key(), &[7; 64]);
                assert_eq!(u.mnemonic(), Some(PHRASE));
            } else {
                assert_eq!(
                    read_plain_identity_key(&dir.path().join("identity")).unwrap()[..],
                    [7; 64]
                );
                assert_eq!(
                    read_seed(&dir.path().join(SEED_FILE))
                        .unwrap()
                        .unwrap()
                        .as_str(),
                    PHRASE
                );
            }
        }
    }
}
