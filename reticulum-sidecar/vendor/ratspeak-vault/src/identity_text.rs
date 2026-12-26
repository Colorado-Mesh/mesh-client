//! The forms an identity's private key is exported and imported in.

use base64::Engine;
use base64::engine::general_purpose::STANDARD as B64;
use ratspeak_api::Secret;
use rns_identity::identity::Identity;
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use crate::backup::IDENTITY_BACKUP_FORMAT;
use crate::{
    EncryptedVault, MAX_IDENTITY_IMPORT_BYTES, VaultError, VaultJob, parse_unique_json,
    validate_passcode,
};

pub const LEGACY_IDENTITY_BACKUP_FORMAT: &str = "ratspeak.identity.v1";
const BASE32_ALPHABET: &[u8; 32] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

#[derive(Debug, Deserialize, Serialize)]
pub struct EncryptedIdentityBackupV2 {
    pub format: String,
    pub kind: String,
    pub vault: EncryptedVault,
    pub identity_hash: String,
    pub lxmf_hash: String,
    #[serde(default)]
    pub display_name: String,
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub nickname: String,
    pub exported_at: f64,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct LegacyIdentityBackupV1 {
    pub format: String,
    pub kind: String,
    pub private_key: Secret,
    pub identity_hash: String,
    pub lxmf_hash: String,
    #[serde(default)]
    pub display_name: String,
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub nickname: String,
    pub exported_at: f64,
}

/// A private key in memory: zeroized when dropped.
pub type KeyBytes = Zeroizing<Vec<u8>>;

#[derive(Debug)]
pub struct ParsedIdentityImport {
    pub key_bytes: KeyBytes,
    pub format: &'static str,
    pub mnemonic: Option<Secret>,
    /// A backup's display name, which an import given no name keeps.
    pub backup_name: Option<String>,
}

fn base32_value(ch: u8) -> Option<u8> {
    match ch {
        b'A'..=b'Z' => Some(ch - b'A'),
        b'a'..=b'z' => Some(ch - b'a'),
        b'2'..=b'7' => Some(ch - b'2' + 26),
        _ => None,
    }
}

pub fn base32_decode_text(text: &str) -> Result<KeyBytes, String> {
    // Sized up front: a grown buffer would leave a copy behind.
    let mut out = Zeroizing::new(Vec::with_capacity(text.len() * 5 / 8 + 1));
    let mut buffer: u32 = 0;
    let mut bits: u8 = 0;
    let mut saw_padding = false;

    for ch in text.bytes() {
        if ch.is_ascii_whitespace() || ch == b'-' {
            continue;
        }
        if ch == b'=' {
            saw_padding = true;
            continue;
        }
        if saw_padding {
            return Err("Invalid base32 private key padding".into());
        }
        let value =
            base32_value(ch).ok_or_else(|| "Invalid base32 private key data".to_string())?;
        buffer = (buffer << 5) | value as u32;
        bits += 5;
        while bits >= 8 {
            bits -= 8;
            out.push(((buffer >> bits) & 0xff) as u8);
            if bits > 0 {
                buffer &= (1 << bits) - 1;
            } else {
                buffer = 0;
            }
        }
    }

    Ok(out)
}

pub fn base32_encode_padded(bytes: &[u8]) -> String {
    // Sized up front: a grown buffer would leave a copy behind.
    let mut out = String::with_capacity(bytes.len().div_ceil(5) * 8);
    let mut buffer: u32 = 0;
    let mut bits: u8 = 0;

    for byte in bytes {
        buffer = (buffer << 8) | *byte as u32;
        bits += 8;
        while bits >= 5 {
            bits -= 5;
            out.push(BASE32_ALPHABET[((buffer >> bits) & 0x1f) as usize] as char);
            if bits > 0 {
                buffer &= (1 << bits) - 1;
            } else {
                buffer = 0;
            }
        }
    }
    if bits > 0 {
        out.push(BASE32_ALPHABET[((buffer << (5 - bits)) & 0x1f) as usize] as char);
    }
    while !out.len().is_multiple_of(8) {
        out.push('=');
    }
    out
}

/// An exported identity: a backup (`passcode` opens a protected one), or the
/// 64-byte key as it is, in hex, base64, or base32.
pub fn parse_private_identity(
    bytes: &[u8],
    passcode: Option<&str>,
    job: &VaultJob,
) -> Result<ParsedIdentityImport, String> {
    if bytes.len() > MAX_IDENTITY_IMPORT_BYTES {
        return Err("Identity import exceeds the 1 MiB limit".into());
    }
    if let Some(passcode) = passcode {
        validate_passcode(passcode).map_err(|e| e.to_string())?;
    }
    if bytes.len() == 64 {
        return Ok(ParsedIdentityImport {
            key_bytes: Zeroizing::new(bytes.to_vec()),
            format: "raw-private-key",
            mnemonic: None,
            backup_name: None,
        });
    }

    let text = std::str::from_utf8(bytes)
        .map_err(|_| "Identity import must be a private identity backup or raw 64-byte key")?
        .trim();
    if text.is_empty() {
        return Err("Identity import is empty".into());
    }

    if text.starts_with('{') {
        let value = parse_unique_json(text.as_bytes(), MAX_IDENTITY_IMPORT_BYTES)
            .map_err(|e| e.to_string())?;
        let format = value.get("format").and_then(|v| v.as_str()).unwrap_or("");
        if format == IDENTITY_BACKUP_FORMAT {
            let backup = serde_json::from_value::<EncryptedIdentityBackupV2>(value)
                .map_err(|_| "Encrypted identity backup is invalid".to_string())?;
            if backup.kind != "private" {
                return Err("Public identity backups are not activatable identities".into());
            }
            let passcode = passcode
                .map(str::trim)
                .filter(|p| !p.is_empty())
                .ok_or_else(|| "Backup PIN required".to_string())?;
            let unlocked = job
                .decrypt_identity(passcode, &backup.vault)
                .map_err(|e| match e {
                    VaultError::Auth => {
                        "Incorrect backup PIN or corrupt identity backup".to_string()
                    }
                    _ => e.to_string(),
                })?;
            let mnemonic = unlocked.mnemonic().map(Secret::new);
            let key_bytes = Zeroizing::new(unlocked.key().to_vec());
            let identity = Identity::from_private_key(&key_bytes)
                .map_err(|e| format!("Invalid identity backup key: {e}"))?;
            let hash_hex = hex::encode(identity.hash);
            if !backup.identity_hash.is_empty() && backup.identity_hash != hash_hex {
                return Err("Identity backup hash does not match private key".into());
            }
            return Ok(ParsedIdentityImport {
                key_bytes,
                format: IDENTITY_BACKUP_FORMAT,
                mnemonic,
                backup_name: Some(backup.display_name),
            });
        }

        if format == LEGACY_IDENTITY_BACKUP_FORMAT {
            let backup = serde_json::from_value::<LegacyIdentityBackupV1>(value)
                .map_err(|_| "Legacy identity backup is invalid".to_string())?;
            if backup.kind != "private" {
                return Err("Public identity backups are not activatable identities".into());
            }
            let key_bytes = B64
                .decode(backup.private_key.expose().trim())
                .map(Zeroizing::new)
                .map_err(|_| "Invalid identity backup key data")?;
            if key_bytes.len() != 64 {
                return Err("Identity backup key must be exactly 64 bytes".into());
            }
            let identity = Identity::from_private_key(&key_bytes)
                .map_err(|e| format!("Invalid identity backup key: {e}"))?;
            let hash_hex = hex::encode(identity.hash);
            if !backup.identity_hash.is_empty() && backup.identity_hash != hash_hex {
                return Err("Identity backup hash does not match private key".into());
            }
            return Ok(ParsedIdentityImport {
                key_bytes,
                format: LEGACY_IDENTITY_BACKUP_FORMAT,
                mnemonic: None,
                backup_name: Some(backup.display_name),
            });
        }

        return Err("Unsupported identity backup format".into());
    }

    if text.len() <= 128
        && let Some(key_bytes) = hex::decode(text)
            .ok()
            .map(Zeroizing::new)
            .filter(|key_bytes| key_bytes.len() == 64)
    {
        return Ok(ParsedIdentityImport {
            key_bytes,
            format: "hex-private-key",
            mnemonic: None,
            backup_name: None,
        });
    }

    if text.len() <= 88
        && let Some(key_bytes) = B64
            .decode(text)
            .ok()
            .map(Zeroizing::new)
            .filter(|key_bytes| key_bytes.len() == 64)
    {
        return Ok(ParsedIdentityImport {
            key_bytes,
            format: "base64-private-key",
            mnemonic: None,
            backup_name: None,
        });
    }

    if text.len() <= 4096 + 104
        && let Some(key_bytes) = base32_decode_text(text)
            .ok()
            .filter(|key_bytes| key_bytes.len() == 64)
    {
        return Ok(ParsedIdentityImport {
            key_bytes,
            format: "base32-private-key",
            mnemonic: None,
            backup_name: None,
        });
    }

    Err("Identity import must contain a private identity, not a public-only identity".into())
}

/// The private key a recovery phrase makes; the phrase is as typed.
#[cfg(feature = "keystore")]
pub fn key_from_phrase(typed: &str) -> Option<KeyBytes> {
    let mut phrase = Zeroizing::new(String::with_capacity(typed.len()));
    for word in typed.split_whitespace() {
        if !phrase.is_empty() {
            phrase.push(' ');
        }
        phrase.extend(word.chars().flat_map(char::to_lowercase));
    }
    if !rns_ratkey::seed::validate_mnemonic(&phrase) {
        return None;
    }
    let derived = rns_ratkey::seed::derive_identity(&phrase).ok()?;
    // Sized up front: a grown buffer would leave a copy behind.
    let mut key = Zeroizing::new(vec![0; 64]);
    key[..32].copy_from_slice(&derived.x25519_secret);
    key[32..].copy_from_slice(&derived.ed25519_seed);
    Some(key)
}
