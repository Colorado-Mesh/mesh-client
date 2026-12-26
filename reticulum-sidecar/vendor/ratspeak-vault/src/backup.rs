//! Identity backups made on a computer, whose passcode costs more memory than
//! the iOS packet tunnel has. The app opens one in its own process and seals
//! it again at the phone's cost before it goes to the host.

use base64::Engine;
use base64::engine::general_purpose::STANDARD as B64;
use zeroize::Zeroizing;

use crate::{
    EncryptedVault, MAX_BASE64_IMPORT_BYTES, MAX_IDENTITY_IMPORT_BYTES, VaultError, VaultParams,
    parse_unique_json, try_acquire_job,
};

pub const IDENTITY_BACKUP_FORMAT: &str = "ratspeak.identity.v2";

/// `base64`, a backup, sealed again under the same `passcode` at this
/// platform's cost; `None` when it needs no change or is no sealed backup,
/// which is the host's to judge.
pub fn reseal_for_host(
    base64: &str,
    passcode: &str,
) -> Result<Option<Zeroizing<String>>, VaultError> {
    reseal(base64, passcode, VaultParams::recommended())
}

fn reseal(
    base64: &str,
    passcode: &str,
    cost: VaultParams,
) -> Result<Option<Zeroizing<String>>, VaultError> {
    let base64 = base64.trim();
    if base64.len() > MAX_BASE64_IMPORT_BYTES {
        return Ok(None);
    }
    let Ok(bytes) = B64.decode(base64).map(Zeroizing::new) else {
        return Ok(None);
    };
    let Ok(mut backup) = parse_unique_json(&bytes, MAX_IDENTITY_IMPORT_BYTES) else {
        return Ok(None);
    };
    if backup["format"] != IDENTITY_BACKUP_FORMAT {
        return Ok(None);
    }
    let Ok(vault) = serde_json::from_value::<EncryptedVault>(backup["vault"].clone()) else {
        return Ok(None);
    };
    if vault.m_cost <= cost.m_cost {
        return Ok(None);
    }
    let job = try_acquire_job()?;
    let opened = job.decrypt_identity(passcode.trim(), &vault)?;
    let sealed = job.seal(passcode.trim(), opened.key(), opened.mnemonic(), cost)?;
    backup["vault"] =
        serde_json::to_value(sealed).map_err(|_| VaultError::InvalidFormat("vault JSON".into()))?;
    Ok(Some(Zeroizing::new(B64.encode(backup.to_string()))))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{TEST_LOCK, encrypt_with_mnemonic};

    const PHONE: VaultParams = VaultParams {
        m_cost: 1024,
        t_cost: 1,
        p_cost: 1,
    };
    const COMPUTER: VaultParams = VaultParams {
        m_cost: 2048,
        t_cost: 1,
        p_cost: 1,
    };

    fn backup(cost: VaultParams) -> String {
        let vault = encrypt_with_mnemonic("123456", &[5; 64], Some("phrase"), cost);
        B64.encode(
            serde_json::json!({
                "format": IDENTITY_BACKUP_FORMAT, "kind": "private", "vault": vault,
                "identity_hash": "ab", "exported_at": 1.5,
            })
            .to_string(),
        )
    }

    #[test]
    fn a_computers_backup_opens_at_the_phones_cost() {
        let _serial = TEST_LOCK.blocking_lock();
        let resealed = reseal(&backup(COMPUTER), " 123456 ", PHONE)
            .unwrap()
            .unwrap();
        let value: serde_json::Value =
            serde_json::from_slice(&B64.decode(resealed.as_str()).unwrap()).unwrap();
        assert_eq!(value["identity_hash"], "ab");
        assert_eq!(value["exported_at"], 1.5);
        let vault: EncryptedVault = serde_json::from_value(value["vault"].clone()).unwrap();
        assert_eq!(vault.m_cost, PHONE.m_cost);
        let opened = crate::decrypt_identity("123456", &vault).unwrap();
        assert_eq!(opened.key(), &[5; 64]);
        assert_eq!(opened.mnemonic(), Some("phrase"));
    }

    #[test]
    fn a_wrong_pin_is_refused_and_everything_else_is_the_hosts() {
        let _serial = TEST_LOCK.blocking_lock();
        assert!(matches!(
            reseal(&backup(COMPUTER), "wrong-pin", PHONE),
            Err(VaultError::Auth)
        ));
        let key = B64.encode([7u8; 64]);
        for untouched in [backup(PHONE).as_str(), key.as_str(), "not base64!"] {
            assert!(reseal(untouched, "123456", PHONE).unwrap().is_none());
        }
    }
}
