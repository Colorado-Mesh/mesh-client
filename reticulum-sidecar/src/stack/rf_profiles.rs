//! Worldwide coordinated, community, and fallback RNode RF profiles
//! (parity with src/shared/regionalProfiles/reticulumRnodeProfiles.json).

use serde::Deserialize;

#[derive(Debug, Clone, Deserialize)]
pub struct RfProfile {
    pub id: String,
    pub tier: String,
    pub label: String,
    pub region: String,
    pub frequency: u64,
    pub bandwidth: u32,
    pub spreading_factor: u8,
    pub coding_rate: u8,
    #[serde(default)]
    pub txpower: Option<i32>,
    #[serde(default)]
    pub max_eirp_dbm: Option<i32>,
    #[serde(default)]
    pub assumed_antenna_gain_dbi: Option<i32>,
    #[serde(default)]
    pub notes: Option<String>,
    #[serde(default)]
    pub canonical_id: Option<String>,
}

#[derive(Debug, Deserialize)]
struct RfProfilesFile {
    profiles: Vec<RfProfile>,
}

fn load_profiles() -> Vec<RfProfile> {
    const JSON: &str =
        include_str!("../../../src/shared/regionalProfiles/reticulumRnodeProfiles.json");
    serde_json::from_str::<RfProfilesFile>(JSON)
        .map(|f| f.profiles)
        .unwrap_or_default()
}

pub fn rf_profile_by_id(id: &str) -> Option<RfProfile> {
    load_profiles().into_iter().find(|p| p.id == id)
}

const DEFAULT_RNODE_PRESET_TXPOWER: i32 = 17;

fn preset_default_txpower(profile: &RfProfile) -> i32 {
    if let Some(max_eirp) = profile.max_eirp_dbm {
        let gain = profile.assumed_antenna_gain_dbi.unwrap_or(0);
        return max_eirp - gain;
    }
    profile.txpower.unwrap_or(DEFAULT_RNODE_PRESET_TXPOWER)
}

/// UI-only antenna gain persisted on the interface row (`extra_config`).
const ANTENNA_GAIN_EXTRA_KEY: &str = "mesh_client_antenna_gain_dbi";

/// Lowest conducted TX the RNode field accepts (`min="1"` in the RF form).
const MIN_CONDUCTED_TXPOWER_DBM: i32 = 1;

/// Stored gain in 0..=30 dBi, including decimals the UI persists (`step="0.1"`).
/// `None` when unset or not a finite value in range.
fn stored_antenna_gain_dbi(extra: &std::collections::HashMap<String, String>) -> Option<f64> {
    let raw = extra.get(ANTENNA_GAIN_EXTRA_KEY)?.trim();
    let gain: f64 = raw.parse().ok()?;
    if gain.is_finite() && (0.0..=30.0).contains(&gain) {
        Some(gain)
    } else {
        None
    }
}

/// Conducted TX for an EIRP-capped preset: floor(cap − stored gain), assumed gain when unset.
/// An existing conducted value already within that limit is left alone.
/// `None` when the budget is below [`MIN_CONDUCTED_TXPOWER_DBM`] — clamping to 0 would
/// still radiate over the cap and must not be reported as a successful repair.
fn eirp_capped_txpower(
    profile: &RfProfile,
    existing: Option<i32>,
    extra: &std::collections::HashMap<String, String>,
) -> Option<i32> {
    let max_eirp = f64::from(profile.max_eirp_dbm.unwrap_or(0));
    let gain = stored_antenna_gain_dbi(extra)
        .unwrap_or_else(|| f64::from(profile.assumed_antenna_gain_dbi.unwrap_or(0)));
    let capped = (max_eirp - gain).floor() as i32;
    if capped < MIN_CONDUCTED_TXPOWER_DBM {
        return None;
    }
    match existing {
        Some(current) if (MIN_CONDUCTED_TXPOWER_DBM..=capped).contains(&current) => Some(current),
        _ => Some(capped),
    }
}

pub fn known_preset_ids() -> Vec<String> {
    load_profiles().into_iter().map(|p| p.id).collect()
}

pub fn presets_wire_json() -> serde_json::Value {
    let profiles = load_profiles();
    let mut coordinated = Vec::new();
    let mut community = Vec::new();
    let mut fallback = Vec::new();
    let mut legacy = Vec::new();
    for p in profiles {
        let entry = serde_json::json!({
            "id": p.id,
            "label": p.label,
            "tier": p.tier,
            "region": p.region,
            "frequency": p.frequency,
            "bandwidth": p.bandwidth,
            "spreading_factor": p.spreading_factor,
            "coding_rate": p.coding_rate,
            "notes": p.notes,
            "canonical_id": p.canonical_id,
        });
        match p.tier.as_str() {
            "coordinated" => coordinated.push(entry),
            "community" => community.push(entry),
            "fallback" => fallback.push(entry),
            _ => legacy.push(entry),
        }
    }
    let mut all = coordinated.clone();
    all.extend(community.clone());
    all.extend(fallback.clone());
    all.extend(legacy.clone());
    serde_json::json!({
        "coordinated": coordinated,
        "community": community,
        "fallback": fallback,
        "legacy": legacy,
        "presets": all,
    })
}

pub fn apply_profile_defaults_to_row(row: &mut crate::stack::types::InterfaceRow) {
    if row.iface_type != "rnode" {
        return;
    }
    let Some(preset_id) = row.preset.as_deref() else {
        return;
    };
    let Some(profile) = rf_profile_by_id(preset_id) else {
        return;
    };
    row.frequency.get_or_insert(profile.frequency);
    row.bandwidth.get_or_insert(profile.bandwidth);
    row.spreading_factor.get_or_insert(profile.spreading_factor);
    row.coding_rate.get_or_insert(profile.coding_rate);
    row.txpower.get_or_insert(preset_default_txpower(&profile));
}

/// Overwrite RF fields from the row's preset profile (config repair when params deviate).
pub fn force_apply_profile_defaults_to_row(row: &mut crate::stack::types::InterfaceRow) {
    if row.iface_type != "rnode" {
        return;
    }
    let Some(preset_id) = row.preset.as_deref() else {
        return;
    };
    let Some(profile) = rf_profile_by_id(preset_id) else {
        return;
    };
    row.frequency = Some(profile.frequency);
    row.bandwidth = Some(profile.bandwidth);
    row.spreading_factor = Some(profile.spreading_factor);
    row.coding_rate = Some(profile.coding_rate);
    if profile.max_eirp_dbm.is_some() {
        match eirp_capped_txpower(&profile, row.txpower, &row.extra_config) {
            Some(txpower) => row.txpower = Some(txpower),
            None => row.enabled = false,
        }
    } else {
        row.txpower = Some(preset_default_txpower(&profile));
    }
}

pub fn row_params_match_preset(row: &crate::stack::types::InterfaceRow) -> bool {
    let Some(preset_id) = row.preset.as_deref() else {
        return true;
    };
    let Some(profile) = rf_profile_by_id(preset_id) else {
        return true;
    };
    params_match_profile(
        row.frequency,
        row.bandwidth,
        row.spreading_factor,
        row.coding_rate,
        &profile,
    )
}

pub fn params_match_profile(
    frequency: Option<u64>,
    bandwidth: Option<u32>,
    spreading_factor: Option<u8>,
    coding_rate: Option<u8>,
    profile: &RfProfile,
) -> bool {
    frequency == Some(profile.frequency)
        && bandwidth == Some(profile.bandwidth)
        && spreading_factor == Some(profile.spreading_factor)
        && coding_rate.unwrap_or(5) == profile.coding_rate
}

/// Prefer the row's explicit preset when its RF params match; otherwise infer from params only.
pub fn profile_for_rnode_row(row: &crate::stack::types::InterfaceRow) -> Option<RfProfile> {
    if let Some(preset_id) = row.preset.as_deref()
        && let Some(profile) = rf_profile_by_id(preset_id)
        && params_match_profile(
            row.frequency,
            row.bandwidth,
            row.spreading_factor,
            row.coding_rate,
            &profile,
        )
    {
        return Some(profile);
    }
    match_params_to_profile(
        row.frequency,
        row.bandwidth,
        row.spreading_factor,
        row.coding_rate,
    )
}

pub fn match_params_to_profile(
    frequency: Option<u64>,
    bandwidth: Option<u32>,
    spreading_factor: Option<u8>,
    coding_rate: Option<u8>,
) -> Option<RfProfile> {
    if frequency.is_none() || bandwidth.is_none() || spreading_factor.is_none() {
        return None;
    }
    load_profiles()
        .into_iter()
        .find(|p| params_match_profile(frequency, bandwidth, spreading_factor, coding_rate, p))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn us_coordinated_is_914875_mhz() {
        let us = rf_profile_by_id("rnode_us").expect("rnode_us");
        assert_eq!(us.frequency, 914_875_000);
        assert_eq!(us.spreading_factor, 8);
    }

    #[test]
    fn legacy_us915_aliases_us_frequency() {
        let legacy = rf_profile_by_id("rnode_us915").expect("rnode_us915");
        let us = rf_profile_by_id("rnode_us").expect("rnode_us");
        assert_eq!(legacy.frequency, us.frequency);
        assert_eq!(legacy.canonical_id.as_deref(), Some("rnode_us"));
    }

    #[test]
    fn eu868_fallback_is_867_2_mhz() {
        let eu = rf_profile_by_id("rnode_eu868").expect("rnode_eu868");
        assert_eq!(eu.frequency, 867_200_000);
    }

    #[test]
    fn kr_preset_txpower_is_eirp_adjusted_for_assumed_antenna_gain() {
        let kr = rf_profile_by_id("rnode_kr").expect("rnode_kr");
        assert_eq!(preset_default_txpower(&kr), 11);
    }

    #[test]
    fn profile_for_row_prefers_explicit_preset_over_param_collision() {
        let kr = rf_profile_by_id("rnode_kr").expect("rnode_kr");
        let row = crate::stack::types::InterfaceRow {
            id: "nv0kr".into(),
            name: "NV0KR".into(),
            iface_type: "rnode".into(),
            enabled: true,
            status: "up".into(),
            host: None,
            port: None,
            preset: Some("rnode_kr".into()),
            serial_port: None,
            frequency: Some(kr.frequency),
            bandwidth: Some(kr.bandwidth),
            txpower: None,
            spreading_factor: Some(kr.spreading_factor),
            coding_rate: Some(kr.coding_rate),
            callsign: None,
            id_interval: None,
            mode: None,
            runtime_mode: None,
            seed_addresses: Vec::new(),
            discoverable: None,
            latitude: None,
            longitude: None,
            height: None,
            discovery_name: None,
            announce_interval_min: None,
            connectable: None,
            reachable_on: None,
            discovery_lxmf_address: None,
            discovery_stamp_value: None,
            discovery_encrypt: None,
            publish_ifac: None,
            network_name: None,
            passphrase: None,
            flow_control: None,
            ignore_config_warnings: None,
            bootstrap_only: None,
            tx_queue_used: None,
            tx_queue_max: None,
            protocol_violations: None,
            ifac_violations: None,
            packet_filter_hits: None,
            tx_dropped_bytes: None,
            host_rssi: None,
            extra_config: std::collections::HashMap::new(),
        };
        let matched = profile_for_rnode_row(&row).expect("profile");
        assert_eq!(matched.id, "rnode_kr");
    }

    #[test]
    fn force_apply_overwrites_wrong_frequency() {
        let mut row = crate::stack::types::InterfaceRow {
            id: "nv0n2".into(),
            name: "NV0N2".into(),
            iface_type: "rnode".into(),
            enabled: true,
            status: "up".into(),
            host: None,
            port: None,
            preset: Some("rnode_us915".into()),
            serial_port: None,
            frequency: Some(915_000_000),
            bandwidth: Some(125_000),
            txpower: None,
            spreading_factor: Some(8),
            coding_rate: Some(5),
            callsign: None,
            id_interval: None,
            mode: None,
            runtime_mode: None,
            seed_addresses: Vec::new(),
            discoverable: None,
            latitude: None,
            longitude: None,
            height: None,
            discovery_name: None,
            announce_interval_min: None,
            connectable: None,
            reachable_on: None,
            discovery_lxmf_address: None,
            discovery_stamp_value: None,
            discovery_encrypt: None,
            publish_ifac: None,
            network_name: None,
            passphrase: None,
            flow_control: None,
            ignore_config_warnings: None,
            bootstrap_only: None,
            tx_queue_used: None,
            tx_queue_max: None,
            protocol_violations: None,
            ifac_violations: None,
            packet_filter_hits: None,
            tx_dropped_bytes: None,
            host_rssi: None,
            extra_config: std::collections::HashMap::new(),
        };
        assert!(!row_params_match_preset(&row));
        force_apply_profile_defaults_to_row(&mut row);
        assert_eq!(row.frequency, Some(914_875_000));
        assert!(row_params_match_preset(&row));
    }

    fn rnode_row(
        preset: &str,
        txpower: Option<i32>,
        extra_config: std::collections::HashMap<String, String>,
    ) -> crate::stack::types::InterfaceRow {
        let profile = rf_profile_by_id(preset).expect("preset");
        crate::stack::types::InterfaceRow {
            id: "nv0".into(),
            name: "NV0".into(),
            iface_type: "rnode".into(),
            enabled: true,
            status: "up".into(),
            host: None,
            port: None,
            preset: Some(preset.into()),
            serial_port: None,
            frequency: Some(profile.frequency),
            bandwidth: Some(profile.bandwidth),
            txpower,
            spreading_factor: Some(profile.spreading_factor),
            coding_rate: Some(profile.coding_rate),
            callsign: None,
            id_interval: None,
            mode: None,
            runtime_mode: None,
            seed_addresses: Vec::new(),
            discoverable: None,
            latitude: None,
            longitude: None,
            height: None,
            discovery_name: None,
            announce_interval_min: None,
            connectable: None,
            reachable_on: None,
            discovery_lxmf_address: None,
            discovery_stamp_value: None,
            discovery_encrypt: None,
            publish_ifac: None,
            network_name: None,
            passphrase: None,
            flow_control: None,
            ignore_config_warnings: None,
            bootstrap_only: None,
            tx_queue_used: None,
            tx_queue_max: None,
            protocol_violations: None,
            ifac_violations: None,
            packet_filter_hits: None,
            tx_dropped_bytes: None,
            host_rssi: None,
            extra_config,
        }
    }

    #[test]
    fn force_apply_korea_uses_stored_gain_and_does_not_raise_txpower() {
        let mut high_gain = std::collections::HashMap::new();
        high_gain.insert("mesh_client_antenna_gain_dbi".into(), "10".into());
        // 14 dBm EIRP − 10 dBi = 4 dBm. The assumed-gain repair (11) would overshoot.
        let mut over = rnode_row("rnode_kr", Some(11), high_gain.clone());
        force_apply_profile_defaults_to_row(&mut over);
        assert_eq!(over.txpower, Some(4));

        let mut under = rnode_row("rnode_kr", Some(2), high_gain);
        force_apply_profile_defaults_to_row(&mut under);
        assert_eq!(under.txpower, Some(2));

        let mut unset = rnode_row("rnode_kr", None, std::collections::HashMap::new());
        force_apply_profile_defaults_to_row(&mut unset);
        assert_eq!(unset.txpower, Some(11));

        let mut already_under = rnode_row("rnode_kr", Some(7), std::collections::HashMap::new());
        force_apply_profile_defaults_to_row(&mut already_under);
        assert_eq!(already_under.txpower, Some(7));

        let mut decimal = std::collections::HashMap::new();
        decimal.insert("mesh_client_antenna_gain_dbi".into(), "10.5".into());
        let mut fractional = rnode_row("rnode_kr", Some(11), decimal);
        force_apply_profile_defaults_to_row(&mut fractional);
        // floor(14 − 10.5) = 3. An integer parse would ignore 10.5 and leave 11.
        assert_eq!(fractional.txpower, Some(3));
        assert!(fractional.enabled);

        let mut over_gain = std::collections::HashMap::new();
        over_gain.insert("mesh_client_antenna_gain_dbi".into(), "20".into());
        let mut impossible = rnode_row("rnode_kr", Some(11), over_gain);
        force_apply_profile_defaults_to_row(&mut impossible);
        assert!(!impossible.enabled);
        assert_eq!(impossible.txpower, Some(11));
    }
}
