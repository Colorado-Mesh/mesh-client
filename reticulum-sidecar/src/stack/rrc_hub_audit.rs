//! Bounded local moderation audit log for the RRC hub (`rrc_hub_audit.json`).

use std::fs;
use std::io::{Read, Write};
use std::path::Path;

use super::rrc_hub_state::{
    RRC_HUB_AUDIT_MAX_BYTES, RRC_HUB_AUDIT_MAX_ENTRIES, RrcHubAuditEntry, RrcHubAuditFile,
    rrc_hub_audit_path,
};

const RRC_HUB_AUDIT_VERSION: u32 = 1;

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| u64::try_from(duration.as_millis()).unwrap_or(u64::MAX))
        .unwrap_or(0)
}

pub fn load_result(storage_dir: &Path) -> Result<Vec<RrcHubAuditEntry>, String> {
    let path = rrc_hub_audit_path(storage_dir);
    let file = match fs::File::open(&path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(format!("read RRC hub audit: {error}")),
    };
    let mut raw = String::new();
    file.take(u64::try_from(RRC_HUB_AUDIT_MAX_BYTES + 1).unwrap_or(u64::MAX))
        .read_to_string(&mut raw)
        .map_err(|error| format!("read RRC hub audit: {error}"))?;
    if raw.len() > RRC_HUB_AUDIT_MAX_BYTES {
        return Err("RRC hub audit exceeds byte limit".into());
    }
    let mut parsed: RrcHubAuditFile =
        serde_json::from_str(&raw).map_err(|error| format!("parse RRC hub audit: {error}"))?;
    if parsed.entries.len() > RRC_HUB_AUDIT_MAX_ENTRIES {
        let drop_count = parsed.entries.len() - RRC_HUB_AUDIT_MAX_ENTRIES;
        parsed.entries.drain(0..drop_count);
    }
    Ok(parsed.entries)
}

fn save(storage_dir: &Path, entries: &[RrcHubAuditEntry]) -> Result<(), String> {
    fs::create_dir_all(storage_dir).map_err(|error| format!("create storage dir: {error}"))?;
    let path = rrc_hub_audit_path(storage_dir);
    let file = RrcHubAuditFile {
        version: RRC_HUB_AUDIT_VERSION,
        entries: entries.to_vec(),
    };
    let raw = serde_json::to_string_pretty(&file).map_err(|error| error.to_string())?;
    let mut handle = tempfile::Builder::new()
        .make_in(storage_dir, |temp_path| {
            let mut options = fs::OpenOptions::new();
            options.write(true).create_new(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                options.mode(0o600);
            }
            options.open(temp_path)
        })
        .map_err(|error| error.to_string())?;
    handle
        .write_all(raw.as_bytes())
        .map_err(|error| error.to_string())?;
    handle
        .as_file()
        .sync_all()
        .map_err(|error| error.to_string())?;
    let temp_path = handle.into_temp_path();
    fs::rename(&temp_path, &path).map_err(|error| error.to_string())?;
    Ok(())
}

pub fn append(storage_dir: &Path, mut entry: RrcHubAuditEntry) -> Result<RrcHubAuditEntry, String> {
    let mut entries = load_result(storage_dir)?;
    let next_id = entries
        .iter()
        .map(|item| item.id)
        .max()
        .unwrap_or(0)
        .saturating_add(1);
    entry.id = next_id;
    if entry.timestamp_ms == 0 {
        entry.timestamp_ms = now_ms();
    }
    entries.push(entry.clone());
    if entries.len() > RRC_HUB_AUDIT_MAX_ENTRIES {
        let drop_count = entries.len() - RRC_HUB_AUDIT_MAX_ENTRIES;
        entries.drain(0..drop_count);
    }
    save(storage_dir, &entries)?;
    Ok(entry)
}

pub fn clear(storage_dir: &Path) -> Result<(), String> {
    let path = rrc_hub_audit_path(storage_dir);
    match fs::remove_file(&path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(format!("remove RRC hub audit: {error}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn audit_is_bounded_and_clear_deletes_file() {
        let dir = tempfile::tempdir().unwrap();
        for index in 0..(RRC_HUB_AUDIT_MAX_ENTRIES + 2) {
            append(
                dir.path(),
                RrcHubAuditEntry {
                    action: format!("action-{index}"),
                    target_hash: Some("aa".repeat(16)),
                    ..RrcHubAuditEntry::default()
                },
            )
            .unwrap();
        }
        let entries = load_result(dir.path()).unwrap();
        assert_eq!(entries.len(), RRC_HUB_AUDIT_MAX_ENTRIES);
        assert_eq!(entries[0].action, "action-2");
        assert_eq!(entries.last().unwrap().action, "action-1001");
        clear(dir.path()).unwrap();
        assert_eq!(load_result(dir.path()).unwrap().len(), 0);
        assert!(!rrc_hub_audit_path(dir.path()).exists());
        assert!(clear(dir.path()).is_ok());
    }

    #[test]
    fn oversized_and_overcount_audit_files_are_bounded() {
        let dir = tempfile::tempdir().unwrap();
        let entries: Vec<RrcHubAuditEntry> = (0..(RRC_HUB_AUDIT_MAX_ENTRIES + 2))
            .map(|index| RrcHubAuditEntry {
                action: format!("action-{index}"),
                ..RrcHubAuditEntry::default()
            })
            .collect();
        save(dir.path(), &entries).unwrap();
        let loaded = load_result(dir.path()).unwrap();
        assert_eq!(loaded.len(), RRC_HUB_AUDIT_MAX_ENTRIES);
        assert_eq!(loaded[0].action, "action-2");

        let oversized = format!(
            "{{\"entries\":[\"{}\" ]}}",
            "x".repeat(RRC_HUB_AUDIT_MAX_BYTES)
        );
        save(dir.path(), &[]).unwrap();
        fs::write(rrc_hub_audit_path(dir.path()), &oversized).unwrap();
        assert!(load_result(dir.path()).is_err());
        assert!(append(dir.path(), RrcHubAuditEntry::default()).is_err());
        assert_eq!(
            fs::read_to_string(rrc_hub_audit_path(dir.path())).unwrap(),
            oversized
        );
    }

    #[test]
    fn corrupt_audit_file_is_preserved_and_reported() {
        let dir = tempfile::tempdir().unwrap();
        let path = rrc_hub_audit_path(dir.path());
        fs::write(&path, "{broken").unwrap();
        assert!(load_result(dir.path()).is_err());
        assert!(append(dir.path(), RrcHubAuditEntry::default()).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "{broken");
    }
}
