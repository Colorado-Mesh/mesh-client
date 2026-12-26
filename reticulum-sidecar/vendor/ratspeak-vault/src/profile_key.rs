//! A profile's key: 32 random bytes everything stored is encrypted under.
//! `.ratspeak/profile.key` keeps it only wrapped, once per way in: a secret in
//! the device's keystore, alone or together with a [`passcode`], and each
//! software identity's private key, which is how a recovery phrase opens a
//! profile whose keystore is gone or whose passcode is forgotten.
//!
//! Without this file nothing opens, so it is kept twice.
//!
//! On iPhone the device's secret can also have a copy in iCloud Keychain
//! ([`Keystore::synced`]), which opens a profile restored to a new phone. It
//! has none until its owner asks for one ([`set_synced`]).

use std::collections::BTreeMap;
use std::io;
use std::path::{Path, PathBuf};

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use chacha20poly1305::aead::{Aead, Payload};
use chacha20poly1305::{KeyInit, XChaCha20Poly1305, XNonce};
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use rns_crypto::{hkdf, random};
use rns_identity::persistence::{durable_write, read_file_bounded};

use crate::seal::SealKey;

pub mod passcode;

/// The wrapped key, in `.ratspeak/`.
pub const KEY_FILE: &str = "profile.key";
/// The same again, read when the first is missing or damaged.
pub const KEY_FILE_COPY: &str = "profile.key.copy";
/// The device secret, in a backup the platform encrypts end to end or a
/// direct transfer between phones; `RatspeakProfileBackup` writes it.
pub const RESTORED_SECRET: &str = "device.restored";
const VERSION: u32 = 1;
const MAX_KEY_FILE_BYTES: usize = 1024 * 1024;
const KEY_LEN: usize = 32;
const NONCE_LEN: usize = 24;

#[derive(Debug, thiserror::Error)]
pub enum ProfileKeyError {
    /// The keystore answered, and has no secret for this profile: a restored
    /// backup, another device, or a keystore that was reset.
    #[error("this device's keystore has no key for the profile")]
    NotOnThisDevice,
    /// It has a passcode, and nobody typed it yet.
    #[error("the profile needs its passcode")]
    PasscodeNeeded,
    /// The keystore did not answer: locked, or not there yet.
    #[error("the device's keystore is unavailable: {0}")]
    KeystoreUnavailable(String),
    /// A secret or identity that opens another profile, not this one.
    #[error("that key does not open this profile")]
    WrongKey,
    #[error("the profile's key file is damaged: {0}")]
    Damaged(String),
    /// A later Ratspeak wrote it.
    #[error("the profile's key file is version {0}, which this build does not know")]
    Newer(u32),
    #[error("{0}")]
    Io(#[from] io::Error),
}

impl ProfileKeyError {
    /// Its kind in one word, for a log.
    pub fn kind(&self) -> &'static str {
        match self {
            Self::NotOnThisDevice => "not_on_this_device",
            Self::PasscodeNeeded => "passcode_needed",
            Self::KeystoreUnavailable(_) => "keystore_unavailable",
            Self::WrongKey => "wrong_key",
            Self::Damaged(_) => "damaged",
            Self::Newer(_) => "newer",
            Self::Io(_) => "io",
        }
    }
}

#[derive(Debug, thiserror::Error)]
pub enum KeystoreError {
    #[error("no such secret")]
    Missing,
    #[error("{0}")]
    Unavailable(String),
}

/// Where a device keeps the secret that opens its profiles.
pub trait Keystore: Send + Sync {
    /// How a key file names this store.
    fn name(&self) -> &'static str;
    fn read(&self, profile: &str) -> Result<Zeroizing<Vec<u8>>, KeystoreError>;
    fn write(&self, profile: &str, secret: &[u8]) -> Result<(), KeystoreError>;
    fn delete(&self, profile: &str) -> Result<(), KeystoreError>;
    /// Whether it can hold more about a profile than its secret.
    fn keeps_counts(&self) -> bool {
        true
    }
    /// Where a copy of each secret goes that follows its owner to a new device.
    fn synced(&self) -> Option<&dyn SyncedSecrets> {
        None
    }
}

/// Copies of device secrets that sync between their owner's devices. Devices
/// that share a restored profile share its name, so each keeps its own copy,
/// named by its `way` in: one deleted here is gone from all of them.
pub trait SyncedSecrets: Send + Sync {
    fn read(&self, profile: &str, way: &str) -> Result<Zeroizing<Vec<u8>>, KeystoreError>;
    fn write(&self, profile: &str, way: &str, secret: &[u8]) -> Result<(), KeystoreError>;
    /// One copy, or with no `way` every device's.
    fn delete(&self, profile: &str, way: Option<&str>) -> Result<(), KeystoreError>;
}

/// The store for a host with no keystore to use: a private file beside the
/// profile. Copying the whole folder copies the key with it.
pub struct FileKeystore {
    path: PathBuf,
}

impl FileKeystore {
    pub const NAME: &'static str = "file";

    /// The default place, in `.ratspeak/`.
    pub fn beside(app_dir: &Path) -> Self {
        Self::at(app_dir.join("device.key"))
    }

    pub fn at(path: PathBuf) -> Self {
        Self { path }
    }
}

impl Keystore for FileKeystore {
    fn name(&self) -> &'static str {
        Self::NAME
    }

    fn keeps_counts(&self) -> bool {
        false
    }

    fn read(&self, _: &str) -> Result<Zeroizing<Vec<u8>>, KeystoreError> {
        match read_file_bounded(&self.path, 2 * KEY_LEN) {
            Ok(Some(secret)) => Ok(Zeroizing::new(secret)),
            Ok(None) => Err(KeystoreError::Missing),
            Err(error) => Err(KeystoreError::Unavailable(error.to_string())),
        }
    }

    fn write(&self, _: &str, secret: &[u8]) -> Result<(), KeystoreError> {
        durable_write(&self.path, secret)
            .map(drop)
            .map_err(|error| KeystoreError::Unavailable(error.to_string()))
    }

    fn delete(&self, _: &str) -> Result<(), KeystoreError> {
        match std::fs::remove_file(&self.path) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => {
                Err(KeystoreError::Unavailable(error.to_string()))
            }
            _ => Ok(()),
        }
    }
}

/// An opened profile key.
#[derive(Clone)]
pub struct ProfileKey(Zeroizing<[u8; KEY_LEN]>);

impl std::fmt::Debug for ProfileKey {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("ProfileKey(..)")
    }
}

fn derive<const N: usize>(from: &[u8], purpose: &str) -> Zeroizing<[u8; N]> {
    let bytes = hkdf::hkdf_sha256(N, from, None, Some(purpose.as_bytes()))
        .expect("a short HKDF output length");
    let mut out = Zeroizing::new([0; N]);
    out.copy_from_slice(&bytes);
    out
}

impl ProfileKey {
    fn generate() -> Self {
        Self(Zeroizing::new(random::random_32()))
    }

    /// The database's key and salt.
    pub fn database(&self) -> (Zeroizing<[u8; 32]>, Zeroizing<[u8; 16]>) {
        (
            derive(&*self.0, "ratspeak/database/v1"),
            derive(&*self.0, "ratspeak/database-salt/v1"),
        )
    }

    /// Attachments, identity keys, and phrases.
    pub fn files(&self) -> SealKey {
        SealKey::new(derive(&*self.0, "ratspeak/files/v1"))
    }
}

#[derive(Clone, Serialize, Deserialize)]
struct DeviceWay {
    /// The [`Keystore::name`] that holds the secret.
    store: String,
    sealed: String,
}

#[derive(Clone, Serialize, Deserialize)]
struct KeyFile {
    version: u32,
    /// Names the profile to a keystore.
    profile: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    device: Option<DeviceWay>,
    /// In place of `device`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    passcode: Option<passcode::PasscodeWay>,
    /// Its owner wants a synced copy of the device's secret.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    synced: bool,
    #[serde(default)]
    identities: BTreeMap<String, String>,
}

impl KeyFile {
    /// The [`Keystore::name`] that holds this device's secret, and what the
    /// secret seals.
    fn way(&self) -> Option<(&str, &str)> {
        let passcode = self
            .passcode
            .as_ref()
            .map(|way| (&*way.store, &*way.sealed));
        passcode.or_else(|| self.device.as_ref().map(|way| (&*way.store, &*way.sealed)))
    }

    /// What [`SyncedSecrets`] call the way in.
    fn way_id(&self) -> Option<String> {
        let (_, sealed) = self.way()?;
        Some(hex::encode(
            &rns_crypto::sha::sha256(sealed.as_bytes())[..8],
        ))
    }

    /// Whether `secret` is this device's, passcode or not.
    fn opened_by(&self, secret: &[u8]) -> bool {
        match (&self.passcode, &self.device) {
            (Some(way), _) => way.holds(secret),
            (None, Some(way)) => unwrap(&way.sealed, secret, DEVICE, &self.profile).is_ok(),
            (None, None) => false,
        }
    }
}

/// A wrapped key as text, bound to its profile and way in.
fn wrap(key: &ProfileKey, with: &[u8], way: &str, profile: &str) -> String {
    let nonce = random::random_bytes(NONCE_LEN);
    let sealed = wrapping(with)
        .encrypt(
            &XNonce::try_from(&nonce[..]).expect("24 bytes"),
            Payload {
                msg: &key.0[..],
                aad: format!("{way}\n{profile}").as_bytes(),
            },
        )
        .expect("32 bytes to seal");
    STANDARD.encode([nonce, sealed].concat())
}

fn unwrap(
    sealed: &str,
    with: &[u8],
    way: &str,
    profile: &str,
) -> Result<ProfileKey, ProfileKeyError> {
    let sealed = STANDARD
        .decode(sealed)
        .ok()
        .filter(|sealed| sealed.len() > NONCE_LEN)
        .ok_or_else(|| ProfileKeyError::Damaged(format!("the {way} entry")))?;
    let (nonce, sealed) = sealed.split_at(NONCE_LEN);
    let opened = wrapping(with)
        .decrypt(
            &XNonce::try_from(nonce).expect("24 bytes"),
            Payload {
                msg: sealed,
                aad: format!("{way}\n{profile}").as_bytes(),
            },
        )
        .map(Zeroizing::new)
        .map_err(|_| ProfileKeyError::WrongKey)?;
    let mut key = Zeroizing::new([0; KEY_LEN]);
    if opened.len() != KEY_LEN {
        return Err(ProfileKeyError::Damaged(format!("the {way} entry")));
    }
    key.copy_from_slice(&opened);
    Ok(ProfileKey(key))
}

fn wrapping(with: &[u8]) -> XChaCha20Poly1305 {
    let key: Zeroizing<[u8; KEY_LEN]> = derive(with, "ratspeak/profile-key/v1");
    XChaCha20Poly1305::new_from_slice(&*key).expect("a 32-byte key")
}

const DEVICE: &str = "device";

fn identity_way(hash: &str) -> String {
    format!("identity/{hash}")
}

fn parse(path: &Path) -> Result<Option<KeyFile>, ProfileKeyError> {
    let Some(bytes) = read_file_bounded(path, MAX_KEY_FILE_BYTES)? else {
        return Ok(None);
    };
    #[derive(Deserialize)]
    struct Version {
        version: u32,
    }
    let damaged = |error: serde_json::Error| ProfileKeyError::Damaged(error.to_string());
    let Version { version } = serde_json::from_slice(&bytes).map_err(damaged)?;
    if version != VERSION {
        return Err(ProfileKeyError::Newer(version));
    }
    serde_json::from_slice(&bytes).map(Some).map_err(damaged)
}

fn load(app_dir: &Path) -> Result<Option<KeyFile>, ProfileKeyError> {
    let first = parse(&app_dir.join(KEY_FILE));
    match first {
        Ok(Some(_)) | Err(ProfileKeyError::Newer(_)) => first,
        Ok(None) | Err(_) => match parse(&app_dir.join(KEY_FILE_COPY)) {
            Ok(Some(copy)) => Ok(Some(copy)),
            Ok(None) => first,
            Err(error) => first.and(Err(error)),
        },
    }
}

fn store(app_dir: &Path, file: &KeyFile) -> Result<(), ProfileKeyError> {
    let bytes = serde_json::to_vec_pretty(file).map_err(io::Error::other)?;
    for name in [KEY_FILE, KEY_FILE_COPY] {
        durable_write(&app_dir.join(name), &bytes).map_err(io::Error::other)?;
    }
    Ok(())
}

fn load_existing(app_dir: &Path) -> Result<KeyFile, ProfileKeyError> {
    load(app_dir)?.ok_or_else(|| io::Error::from(io::ErrorKind::NotFound).into())
}

/// Whether the profile has a key.
pub fn exists(app_dir: &Path) -> bool {
    [KEY_FILE, KEY_FILE_COPY]
        .iter()
        .any(|name| app_dir.join(name).exists())
}

/// What the profile's key file calls it; `None` for a profile without one.
pub fn name(app_dir: &Path) -> Result<Option<String>, ProfileKeyError> {
    Ok(load(app_dir)?.map(|file| file.profile))
}

/// The profile in `app_dir` is being deleted: `keystore` forgets its secret.
pub fn discard(app_dir: &Path, keystore: &dyn Keystore) -> Result<(), ProfileKeyError> {
    let Some(file) = load(app_dir)? else {
        return Ok(());
    };
    if file.way().is_none_or(|(store, _)| store != keystore.name()) {
        return Ok(());
    }
    if let (Some(synced), Some(way)) = (keystore.synced(), file.way_id()) {
        forget_synced(synced, &file.profile, Some(&way));
    }
    if let Err(error) = passcode::clear_misses(app_dir, keystore) {
        tracing::warn!(
            reason = "misses_left",
            kind = error.kind(),
            "a deleted profile's count stays"
        );
    }
    keystore
        .delete(&file.profile)
        .map_err(|error| ProfileKeyError::KeystoreUnavailable(error.to_string()))
}

/// Forget a key nothing is encrypted under.
pub fn remove(app_dir: &Path) -> Result<(), ProfileKeyError> {
    for name in [KEY_FILE_COPY, KEY_FILE] {
        match std::fs::remove_file(app_dir.join(name)) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error.into()),
            _ => {}
        }
    }
    Ok(())
}

/// Make the profile's key, opened by `keystore`, and prove it opens again
/// before anything is encrypted under it.
pub fn create(app_dir: &Path, keystore: &dyn Keystore) -> Result<ProfileKey, ProfileKeyError> {
    let key = ProfileKey::generate();
    let file = KeyFile {
        version: VERSION,
        profile: uuid::Uuid::new_v4().simple().to_string(),
        device: None,
        passcode: None,
        synced: false,
        identities: BTreeMap::new(),
    };
    set_device(app_dir, file, &key, keystore)?;
    Ok(key)
}

/// A new secret on its way into the keystore. Until the key file names it, the
/// entry holds the last one too, so stopping anywhere locks nobody out.
struct NextSecret {
    secret: Zeroizing<Vec<u8>>,
    /// The way in it replaces, when that was this device's own.
    replaces: Option<String>,
}

impl NextSecret {
    fn begin(file: &KeyFile, keystore: &dyn Keystore) -> Result<Self, ProfileKeyError> {
        let last = match held_secret(file, keystore) {
            Ok(last) => Some(last),
            Err(ProfileKeyError::NotOnThisDevice) => None,
            Err(error) => return Err(error),
        };
        let secret = Zeroizing::new(random::random_32().to_vec());
        let last_bytes = last.as_deref().map_or(&[][..], |last| last);
        let entry = Zeroizing::new([&secret[..], last_bytes].concat());
        keystore
            .write(&file.profile, &entry)
            .map_err(|error| ProfileKeyError::KeystoreUnavailable(error.to_string()))?;
        Ok(Self {
            secret,
            replaces: last.and_then(|_| file.way_id()),
        })
    }

    /// `file` is stored and opens: the last secret opens nothing any more.
    fn settle(self, file: &KeyFile, keystore: &dyn Keystore) {
        if let (Some(synced), Some(last)) = (keystore.synced(), &self.replaces)
            && file.synced
        {
            forget_synced(synced, &file.profile, Some(last));
        }
        keep_one(file, &self.secret, keystore);
        keep_synced(file, &self.secret, keystore);
    }
}

fn keep_one(file: &KeyFile, secret: &[u8], keystore: &dyn Keystore) {
    if keystore.write(&file.profile, secret).is_err() {
        tracing::warn!(
            reason = "last_secret_left",
            "the keystore keeps a replaced secret until the next start"
        );
    }
}

/// This device's secret, as its keystore holds it.
fn held_secret(
    file: &KeyFile,
    keystore: &dyn Keystore,
) -> Result<Zeroizing<Vec<u8>>, ProfileKeyError> {
    let entry = keystore.read(&file.profile).map_err(|error| match error {
        KeystoreError::Missing => ProfileKeyError::NotOnThisDevice,
        KeystoreError::Unavailable(why) => ProfileKeyError::KeystoreUnavailable(why),
    })?;
    // One that opens nothing is as good as none.
    let (at, secret) = entry
        .chunks(KEY_LEN)
        .enumerate()
        .find(|(_, secret)| file.opened_by(secret))
        .ok_or(ProfileKeyError::NotOnThisDevice)?;
    // While the last secret is the live one, a change is under way or stopped.
    if at == 0 && entry.len() > KEY_LEN {
        keep_one(file, secret, keystore);
    }
    Ok(Zeroizing::new(secret.to_vec()))
}

fn set_device(
    app_dir: &Path,
    mut file: KeyFile,
    key: &ProfileKey,
    keystore: &dyn Keystore,
) -> Result<(), ProfileKeyError> {
    let next = NextSecret::begin(&file, keystore)?;
    file.passcode = None;
    file.device = Some(DeviceWay {
        store: keystore.name().into(),
        sealed: wrap(key, &next.secret, DEVICE, &file.profile),
    });
    store(app_dir, &file)?;
    let file = load_existing(app_dir)?;
    let way = file.device.as_ref().ok_or(ProfileKeyError::WrongKey)?;
    let (opened, _) = open_here(&file, way, keystore)?;
    if *opened.0 != *key.0 {
        return Err(ProfileKeyError::WrongKey);
    }
    next.settle(&file, keystore);
    passcode::clear_misses(app_dir, keystore)
}

/// Open the key with the secret `keystore` holds, and hand that over too.
fn open_here(
    file: &KeyFile,
    way: &DeviceWay,
    keystore: &dyn Keystore,
) -> Result<(ProfileKey, Zeroizing<Vec<u8>>), ProfileKeyError> {
    let secret = held_secret(file, keystore)?;
    let key = unwrap(&way.sealed, &secret, DEVICE, &file.profile)?;
    Ok((key, secret))
}

/// See that the device's secret has its synced copy, when its owner wants one.
/// The profile opens without it, so a failure is only logged.
fn keep_synced(file: &KeyFile, secret: &[u8], keystore: &dyn Keystore) {
    let (Some(synced), Some(way), true) = (keystore.synced(), file.way_id(), file.synced) else {
        return;
    };
    let kept = match synced.read(&file.profile, &way) {
        Ok(held) if *held == *secret => Ok(()),
        Ok(_) | Err(KeystoreError::Missing) => synced.write(&file.profile, &way, secret),
        Err(error) => Err(error),
    };
    if kept.is_err() {
        tracing::warn!(
            reason = "key_not_synced",
            "the profile's key has no synced copy"
        );
    }
}

fn forget_synced(synced: &dyn SyncedSecrets, profile: &str, way: Option<&str>) -> bool {
    match synced.delete(profile, way) {
        Ok(()) | Err(KeystoreError::Missing) => true,
        Err(KeystoreError::Unavailable(_)) => {
            tracing::warn!(reason = "synced_key_left", "a synced key was not deleted");
            false
        }
    }
}

/// Whether the device's secret has a synced copy; `None` where nothing syncs
/// one.
pub fn is_synced(app_dir: &Path, keystore: &dyn Keystore) -> Result<Option<bool>, ProfileKeyError> {
    Ok(load(app_dir)?
        .filter(|file| {
            keystore.synced().is_some()
                && file
                    .way()
                    .is_some_and(|(store, _)| store == keystore.name())
        })
        .map(|file| file.synced))
}

/// Keep a synced copy of the device's secret, or keep none and delete every
/// device's. A failure leaves the choice as it was, to be made again.
pub fn set_synced(
    app_dir: &Path,
    keystore: &dyn Keystore,
    synced: bool,
) -> Result<(), ProfileKeyError> {
    let _changing = changing();
    let mut file = load_existing(app_dir)?;
    let way = file.way_id().ok_or(ProfileKeyError::NotOnThisDevice)?;
    let unavailable = |why: &str| ProfileKeyError::KeystoreUnavailable(why.into());
    let copies = keystore
        .synced()
        .ok_or_else(|| unavailable("nothing syncs a key here"))?;
    let secret = held_secret(&file, keystore)?;
    if synced {
        copies
            .write(&file.profile, &way, &secret)
            .map_err(|error| unavailable(&error.to_string()))?;
    } else if !forget_synced(copies, &file.profile, None) {
        return Err(unavailable("a synced key was not deleted"));
    }
    file.synced = synced;
    let stored = store(app_dir, &file);
    if stored.is_err() && synced {
        forget_synced(copies, &file.profile, Some(&way));
    }
    stored
}

/// Open the profile's key with whichever of `keystores` its file names;
/// `None` for a profile without one.
pub fn open(
    app_dir: &Path,
    keystores: &[&dyn Keystore],
) -> Result<Option<ProfileKey>, ProfileKeyError> {
    let Some(file) = load(app_dir)? else {
        return Ok(None);
    };
    if file.passcode.is_some() {
        return Err(ProfileKeyError::PasscodeNeeded);
    }
    let Some(way) = &file.device else {
        return Err(ProfileKeyError::NotOnThisDevice);
    };
    let keystore = store_named(keystores, &way.store)?;
    match open_here(&file, way, keystore) {
        Err(ProfileKeyError::NotOnThisDevice) => {
            match restored(app_dir, &file, &way.sealed, keystore) {
                Err(ProfileKeyError::NotOnThisDevice) => from_synced(app_dir, keystore),
                opened => opened,
            }
            .map(Some)
        }
        Ok((key, secret)) => {
            remove_restored(app_dir);
            keep_synced(&file, &secret, keystore);
            Ok(Some(key))
        }
        Err(error) => Err(error),
    }
}

/// Whichever of `keystores` holds this device's secret.
pub fn store_of<'a>(
    app_dir: &Path,
    keystores: &[&'a dyn Keystore],
) -> Result<&'a dyn Keystore, ProfileKeyError> {
    let file = load_existing(app_dir)?;
    let (store, _) = file.way().ok_or(ProfileKeyError::NotOnThisDevice)?;
    store_named(keystores, store)
}

fn store_named<'a>(
    keystores: &[&'a dyn Keystore],
    name: &str,
) -> Result<&'a dyn Keystore, ProfileKeyError> {
    keystores
        .iter()
        .copied()
        .find(|keystore| keystore.name() == name)
        .ok_or_else(|| {
            ProfileKeyError::KeystoreUnavailable(format!("this host does not use {name}"))
        })
}

/// Open with the synced copy of the device the profile was restored from, and
/// give this one a way in of its own.
fn from_synced(app_dir: &Path, keystore: &dyn Keystore) -> Result<ProfileKey, ProfileKeyError> {
    let _changing = changing();
    let file = load_existing(app_dir)?;
    let (Some(synced), Some(way)) = (keystore.synced(), &file.device) else {
        return Err(ProfileKeyError::NotOnThisDevice);
    };
    let id = file.way_id().ok_or(ProfileKeyError::NotOnThisDevice)?;
    let secret = synced.read(&file.profile, &id).map_err(|error| {
        // The device's own keystore answered, so this is no reason to wait.
        if let KeystoreError::Unavailable(_) = error {
            tracing::warn!(reason = "synced_key_unread", "no synced key could be read");
        }
        ProfileKeyError::NotOnThisDevice
    })?;
    let key = unwrap(&way.sealed, &secret, DEVICE, &file.profile)
        .map_err(|_| ProfileKeyError::NotOnThisDevice)?;
    if let Err(error) = set_device(app_dir, file, &key, keystore) {
        tracing::warn!(
            reason = "synced_key_not_kept",
            kind = error.kind(),
            "the keystore did not take the synced key; the next start tries again"
        );
    }
    Ok(key)
}

/// Open with the device secret a protected backup brought along, and put it
/// in this device's keystore.
fn restored(
    app_dir: &Path,
    file: &KeyFile,
    sealed: &str,
    keystore: &dyn Keystore,
) -> Result<ProfileKey, ProfileKeyError> {
    let secret = restored_secret(app_dir, file)?.ok_or(ProfileKeyError::NotOnThisDevice)?;
    let key = unwrap(sealed, &secret, DEVICE, &file.profile)?;
    keep_restored(app_dir, file, &secret, keystore);
    Ok(key)
}

/// The one a protected backup brought, when it is this profile's.
fn restored_secret(
    app_dir: &Path,
    file: &KeyFile,
) -> Result<Option<Zeroizing<Vec<u8>>>, ProfileKeyError> {
    let brought = read_file_bounded(&app_dir.join(RESTORED_SECRET), 2 * KEY_LEN)?;
    Ok(brought.map(Zeroizing::new).and_then(|brought| {
        brought
            .chunks(KEY_LEN)
            .find(|secret| file.opened_by(secret))
            .map(|secret| Zeroizing::new(secret.to_vec()))
    }))
}

fn keep_restored(app_dir: &Path, file: &KeyFile, secret: &[u8], keystore: &dyn Keystore) {
    let kept = keystore.write(&file.profile, secret).is_ok()
        && keystore
            .read(&file.profile)
            .is_ok_and(|held| *held == *secret);
    if kept {
        remove_restored(app_dir);
    } else {
        tracing::warn!(
            reason = "restored_key_not_kept",
            "the keystore did not take the restored key; the next start tries again"
        );
    }
}

/// It lies in the clear, so it goes as soon as the keystore has it.
fn remove_restored(app_dir: &Path) {
    match std::fs::remove_file(app_dir.join(RESTORED_SECRET)) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => tracing::warn!(
            reason = "restored_key_left",
            kind = ?error.kind(),
            "could not remove the restored key"
        ),
        _ => {}
    }
}

/// Held while the key file is read, changed, and written back.
fn changing() -> std::sync::MutexGuard<'static, ()> {
    static CHANGING: std::sync::Mutex<()> = std::sync::Mutex::new(());
    CHANGING
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// The identities that open the profile.
pub fn identities(app_dir: &Path) -> Result<Vec<String>, ProfileKeyError> {
    Ok(load(app_dir)?.map_or_else(Vec::new, |file| file.identities.into_keys().collect()))
}

/// Let the identity `hash` open the profile with its private key.
pub fn add_identity(
    app_dir: &Path,
    key: &ProfileKey,
    hash: &str,
    private_key: &[u8],
) -> Result<(), ProfileKeyError> {
    let _changing = changing();
    let mut file = load_existing(app_dir)?;
    let way = identity_way(hash);
    if let Some(sealed) = file.identities.get(hash)
        && unwrap(sealed, private_key, &way, &file.profile).is_ok_and(|held| *held.0 == *key.0)
    {
        return Ok(());
    }
    let sealed = wrap(key, private_key, &way, &file.profile);
    file.identities.insert(hash.into(), sealed);
    store(app_dir, &file)
}

/// The identity `hash` no longer opens the profile.
pub fn remove_identity(app_dir: &Path, hash: &str) -> Result<(), ProfileKeyError> {
    let _changing = changing();
    let Some(mut file) = load(app_dir)? else {
        return Ok(());
    };
    if file.identities.remove(hash).is_none() {
        return Ok(());
    }
    store(app_dir, &file)
}

/// No identity opens the profile any more: they are all being erased.
pub fn remove_identities(app_dir: &Path) -> Result<(), ProfileKeyError> {
    let _changing = changing();
    match load(app_dir)? {
        Some(mut file) if !file.identities.is_empty() => {
            file.identities.clear();
            store(app_dir, &file)
        }
        _ => Ok(()),
    }
}

/// Open the profile with an identity's private key, and give this device its
/// own way in again.
pub fn recover(
    app_dir: &Path,
    hash: &str,
    private_key: &[u8],
    keystore: &dyn Keystore,
) -> Result<ProfileKey, ProfileKeyError> {
    let _changing = changing();
    let file = load_existing(app_dir)?;
    let sealed = file.identities.get(hash).ok_or(ProfileKeyError::WrongKey)?;
    let key = unwrap(sealed, private_key, &identity_way(hash), &file.profile)?;
    set_device(app_dir, file, &key, keystore)?;
    Ok(key)
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::sync::Mutex;

    #[derive(Default)]
    pub(crate) struct Memory {
        pub(crate) secrets: Mutex<HashMap<String, Vec<u8>>>,
        pub(crate) locked: std::sync::atomic::AtomicBool,
        cloud: Option<std::sync::Arc<Cloud>>,
    }

    /// What devices of one owner sync.
    #[derive(Default)]
    pub(crate) struct Cloud(Mutex<HashMap<(String, String), Vec<u8>>>);

    impl Cloud {
        pub(crate) fn device(self: &std::sync::Arc<Self>) -> Memory {
            Memory {
                cloud: Some(self.clone()),
                ..Memory::default()
            }
        }
        pub(crate) fn len(&self) -> usize {
            self.0.lock().unwrap().len()
        }
    }

    impl SyncedSecrets for Cloud {
        fn read(&self, profile: &str, way: &str) -> Result<Zeroizing<Vec<u8>>, KeystoreError> {
            let held = self.0.lock().unwrap();
            let secret = held.get(&(profile.into(), way.into()));
            secret
                .cloned()
                .map(Zeroizing::new)
                .ok_or(KeystoreError::Missing)
        }
        fn write(&self, profile: &str, way: &str, secret: &[u8]) -> Result<(), KeystoreError> {
            let mut held = self.0.lock().unwrap();
            held.insert((profile.into(), way.into()), secret.into());
            Ok(())
        }
        fn delete(&self, profile: &str, way: Option<&str>) -> Result<(), KeystoreError> {
            self.0.lock().unwrap().retain(|(held, its_way), _| {
                held != profile || way.is_some_and(|way| way != its_way)
            });
            Ok(())
        }
    }

    impl Memory {
        fn check(&self) -> Result<(), KeystoreError> {
            if self.locked.load(std::sync::atomic::Ordering::Relaxed) {
                return Err(KeystoreError::Unavailable("locked".into()));
            }
            Ok(())
        }
    }

    impl Keystore for Memory {
        fn name(&self) -> &'static str {
            "memory"
        }
        fn read(&self, profile: &str) -> Result<Zeroizing<Vec<u8>>, KeystoreError> {
            self.check()?;
            let secrets = self.secrets.lock().unwrap();
            let secret = secrets.get(profile).ok_or(KeystoreError::Missing)?;
            Ok(Zeroizing::new(secret.clone()))
        }
        fn write(&self, profile: &str, secret: &[u8]) -> Result<(), KeystoreError> {
            self.check()?;
            let mut secrets = self.secrets.lock().unwrap();
            secrets.insert(profile.into(), secret.into());
            Ok(())
        }
        fn delete(&self, profile: &str) -> Result<(), KeystoreError> {
            self.secrets.lock().unwrap().remove(profile);
            Ok(())
        }
        fn synced(&self) -> Option<&dyn SyncedSecrets> {
            self.cloud.as_deref().map(|cloud| cloud as _)
        }
    }

    /// The profile as a backup restores it, without the device's keystore.
    pub(crate) fn backed_up(dir: &Path) -> tempfile::TempDir {
        let copy = tempfile::tempdir().unwrap();
        for name in [KEY_FILE, KEY_FILE_COPY] {
            std::fs::copy(dir.join(name), copy.path().join(name)).unwrap();
        }
        copy
    }

    pub(crate) fn profile() -> (tempfile::TempDir, Memory, ProfileKey) {
        let dir = tempfile::tempdir().unwrap();
        let store = Memory::default();
        let key = create(dir.path(), &store).unwrap();
        (dir, store, key)
    }

    #[test]
    fn a_deleted_profile_leaves_no_secret_behind() {
        let (dir, store, _) = profile();
        let name = name(dir.path()).unwrap().unwrap();
        assert!(store.secrets.lock().unwrap().contains_key(&name));
        discard(dir.path(), &FileKeystore::beside(dir.path())).unwrap();
        assert!(store.secrets.lock().unwrap().contains_key(&name));
        discard(dir.path(), &store).unwrap();
        assert!(store.secrets.lock().unwrap().is_empty());
        discard(tempfile::tempdir().unwrap().path(), &store).unwrap();
    }

    #[test]
    fn the_device_opens_what_it_made() {
        let (dir, store, key) = profile();
        let opened = open(dir.path(), &[&store]).unwrap().unwrap();
        assert_eq!(opened.0, key.0);
        assert_eq!(opened.database(), key.database());
        assert_ne!(*key.database().0, *key.0);
        assert!(
            open(tempfile::tempdir().unwrap().path(), &[&store])
                .unwrap()
                .is_none()
        );
    }

    #[test]
    fn a_protected_backup_opens_on_a_new_device_and_leaves_no_secret_behind() {
        let (dir, store, key) = profile();
        let file = load_existing(dir.path()).unwrap();
        let secret = store.read(&file.profile).unwrap();
        let carried = dir.path().join(RESTORED_SECRET);

        let new_device = Memory::default();
        std::fs::write(&carried, [7; KEY_LEN]).unwrap();
        assert!(matches!(
            open(dir.path(), &[&new_device]),
            Err(ProfileKeyError::NotOnThisDevice)
        ));
        std::fs::write(&carried, &*secret).unwrap();
        for _ in 0..2 {
            let opened = open(dir.path(), &[&new_device]).unwrap().unwrap();
            assert_eq!(opened.0, key.0);
            assert!(!carried.exists());
        }
        // One a stopped backup left on the device that made it.
        std::fs::write(&carried, &*secret).unwrap();
        open(dir.path(), &[&store]).unwrap().unwrap();
        assert!(!carried.exists());

        // Kept while the keystore cannot be reached.
        std::fs::write(&carried, &*secret).unwrap();
        new_device
            .locked
            .store(true, std::sync::atomic::Ordering::Relaxed);
        assert!(matches!(
            open(dir.path(), &[&new_device]),
            Err(ProfileKeyError::KeystoreUnavailable(_))
        ));
        assert!(carried.exists());
    }

    #[test]
    fn a_synced_key_opens_a_restored_profile_on_each_new_device() {
        let cloud = std::sync::Arc::new(Cloud::default());
        let (old, old_phone) = (tempfile::tempdir().unwrap(), cloud.device());
        let key = create(old.path(), &old_phone).unwrap();
        set_synced(old.path(), &old_phone, true).unwrap();
        assert_eq!(cloud.len(), 1);
        let first = backed_up(old.path());

        let (new, new_phone) = (backed_up(first.path()), cloud.device());
        for _ in 0..2 {
            let opened = open(new.path(), &[&new_phone]).unwrap().unwrap();
            assert_eq!(opened.0, key.0);
            assert_eq!(cloud.len(), 2);
        }
        // The old phone's data is erased, and the new one's next backup still opens.
        let second = backed_up(new.path());
        discard(old.path(), &old_phone).unwrap();
        assert_eq!(cloud.len(), 1);
        let third = open(second.path(), &[&cloud.device()]).unwrap().unwrap();
        assert_eq!(third.0, key.0);
        assert!(matches!(
            open(first.path(), &[&cloud.device()]),
            Err(ProfileKeyError::NotOnThisDevice)
        ));
    }

    #[test]
    fn a_synced_key_arrives_late_or_never_and_another_owners_opens_nothing() {
        let cloud = std::sync::Arc::new(Cloud::default());
        let dir = tempfile::tempdir().unwrap();
        let old_phone = cloud.device();
        create(dir.path(), &old_phone).unwrap();
        set_synced(dir.path(), &old_phone, true).unwrap();
        let restored = backed_up(dir.path());
        let empty = std::sync::Arc::new(Cloud::default());
        let phone = empty.device();
        let lost = || {
            matches!(
                open(restored.path(), &[&phone]),
                Err(ProfileKeyError::NotOnThisDevice)
            )
        };
        assert!(lost() && lost());
        let held = cloud.0.lock().unwrap().clone();
        for name in held.keys() {
            empty.0.lock().unwrap().insert(name.clone(), vec![7; 32]);
        }
        assert!(lost());
        *empty.0.lock().unwrap() = held;
        assert!(open(restored.path(), &[&phone]).unwrap().is_some());
    }

    #[test]
    fn a_key_goes_to_the_cloud_only_while_its_owner_wants_it_there() {
        let cloud = std::sync::Arc::new(Cloud::default());
        let (dir, phone) = (tempfile::tempdir().unwrap(), cloud.device());
        let key = create(dir.path(), &phone).unwrap();
        open(dir.path(), &[&phone]).unwrap().unwrap();
        assert_eq!(is_synced(dir.path(), &phone).unwrap(), Some(false));
        assert_eq!(cloud.len(), 0);
        assert!(matches!(
            open(backed_up(dir.path()).path(), &[&cloud.device()]),
            Err(ProfileKeyError::NotOnThisDevice)
        ));

        set_synced(dir.path(), &phone, true).unwrap();
        let other = backed_up(dir.path());
        open(other.path(), &[&cloud.device()]).unwrap().unwrap();
        assert_eq!(cloud.len(), 2);
        assert_eq!(is_synced(dir.path(), &phone).unwrap(), Some(true));

        set_synced(dir.path(), &phone, false).unwrap();
        assert_eq!(is_synced(dir.path(), &phone).unwrap(), Some(false));
        let opened = open(dir.path(), &[&phone]).unwrap().unwrap();
        assert_eq!((opened.0, cloud.len()), (key.0.clone(), 0));
        // Recovering changes the device's secret, not the owner's choice.
        let owner = [9; 64];
        add_identity(dir.path(), &key, "ada", &owner).unwrap();
        recover(dir.path(), "ada", &owner, &phone).unwrap();
        assert_eq!(cloud.len(), 0);

        set_synced(dir.path(), &phone, true).unwrap();
        assert_eq!(cloud.len(), 1);
        let (dir, plain, _) = profile();
        assert_eq!(is_synced(dir.path(), &plain).unwrap(), None);
        assert!(set_synced(dir.path(), &plain, true).is_err());
    }

    #[test]
    fn nothing_on_disk_is_the_key() {
        let (dir, _, key) = profile();
        for name in [KEY_FILE, KEY_FILE_COPY] {
            let text = std::fs::read_to_string(dir.path().join(name)).unwrap();
            assert!(!text.contains(&STANDARD.encode(*key.0)));
            assert!(!text.contains(&hex::encode(*key.0)));
        }
    }

    #[test]
    fn a_lost_keystore_opens_with_an_identity_and_works_again() {
        let (dir, _, key) = profile();
        add_identity(dir.path(), &key, "aa", &[1; 64]).unwrap();
        add_identity(dir.path(), &key, "bb", &[2; 64]).unwrap();
        assert_eq!(identities(dir.path()).unwrap(), ["aa", "bb"]);

        let new_phone = Memory::default();
        assert!(matches!(
            open(dir.path(), &[&new_phone]),
            Err(ProfileKeyError::NotOnThisDevice)
        ));
        for (hash, private) in [("aa", [2; 64]), ("cc", [1; 64])] {
            assert!(matches!(
                recover(dir.path(), hash, &private, &new_phone),
                Err(ProfileKeyError::WrongKey)
            ));
        }
        let found = recover(dir.path(), "bb", &[2; 64], &new_phone).unwrap();
        assert_eq!(found.0, key.0);
        assert_eq!(open(dir.path(), &[&new_phone]).unwrap().unwrap().0, key.0);
        assert_eq!(identities(dir.path()).unwrap(), ["aa", "bb"]);

        remove_identity(dir.path(), "bb").unwrap();
        assert!(recover(dir.path(), "bb", &[2; 64], &new_phone).is_err());
    }

    #[test]
    fn a_locked_keystore_is_not_a_lost_one() {
        let (dir, store, _) = profile();
        store
            .locked
            .store(true, std::sync::atomic::Ordering::Relaxed);
        assert!(matches!(
            open(dir.path(), &[&store]),
            Err(ProfileKeyError::KeystoreUnavailable(_))
        ));
        let other = tempfile::tempdir().unwrap();
        assert!(create(other.path(), &store).is_err());
        assert!(!exists(other.path()), "no key file without its keystore");
    }

    #[test]
    fn either_copy_of_the_key_file_is_enough() {
        for broken in [KEY_FILE, KEY_FILE_COPY] {
            let (dir, store, key) = profile();
            std::fs::write(dir.path().join(broken), b"{\"version\":1").unwrap();
            assert_eq!(open(dir.path(), &[&store]).unwrap().unwrap().0, key.0);
            std::fs::remove_file(dir.path().join(broken)).unwrap();
            assert_eq!(open(dir.path(), &[&store]).unwrap().unwrap().0, key.0);
            add_identity(dir.path(), &key, "aa", &[1; 64]).unwrap();
            assert!(dir.path().join(broken).exists(), "both are written again");
        }
        let (dir, store, _) = profile();
        for name in [KEY_FILE, KEY_FILE_COPY] {
            std::fs::write(dir.path().join(name), b"{").unwrap();
        }
        assert!(matches!(
            open(dir.path(), &[&store]),
            Err(ProfileKeyError::Damaged(_))
        ));
    }

    #[test]
    fn a_later_versions_file_is_left_alone() {
        let (dir, store, key) = profile();
        std::fs::write(dir.path().join(KEY_FILE), b"{\"version\":2}").unwrap();
        assert!(matches!(
            open(dir.path(), &[&store]),
            Err(ProfileKeyError::Newer(2))
        ));
        assert!(add_identity(dir.path(), &key, "aa", &[1; 64]).is_err());
    }

    #[test]
    fn a_way_in_moved_from_another_profile_does_not_open_this_one() {
        let (dir, _, key) = profile();
        let (other, _, other_key) = profile();
        add_identity(dir.path(), &key, "aa", &[1; 64]).unwrap();
        add_identity(other.path(), &other_key, "aa", &[1; 64]).unwrap();
        let mut file = load(dir.path()).unwrap().unwrap();
        file.identities = load(other.path()).unwrap().unwrap().identities;
        store(dir.path(), &file).unwrap();
        assert!(recover(dir.path(), "aa", &[1; 64], &Memory::default()).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn the_file_keystore_is_private() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let store = FileKeystore::beside(dir.path());
        create(dir.path(), &store).unwrap();
        assert!(open(dir.path(), &[&store]).unwrap().is_some());
        let mode = std::fs::metadata(dir.path().join("device.key")).unwrap();
        assert_eq!(mode.permissions().mode() & 0o777, 0o600);
        store.delete("").unwrap();
        assert!(matches!(
            open(dir.path(), &[&store]),
            Err(ProfileKeyError::NotOnThisDevice)
        ));
    }
}
