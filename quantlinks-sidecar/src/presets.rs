// SPDX-FileCopyrightText: 2026 mesh-client contributors
// SPDX-License-Identifier: GPL-3.0-or-later
//! Named bundles of grant rules.

use net_access::IntegrationCapability as C;
use net_access::ResourceKind as K;
use net_access::{CapabilityRule, ResourceId, ResourceSelector};

use crate::store::{Failure, Outcome};

pub const PRESETS: [&str; 4] = ["observe", "receive", "messaging", "manage"];

fn rule(capability: C, kind: K, id: Option<&str>) -> Outcome<CapabilityRule> {
    let selector = match id {
        Some(id) => ResourceSelector::one(kind, ResourceId::new(id)?),
        None => ResourceSelector::kind(kind),
    };
    Ok(CapabilityRule {
        capability,
        resources: vec![selector],
    })
}

fn name<T: serde::Serialize>(value: &T) -> Outcome<String> {
    Ok(serde_json::from_value(serde_json::to_value(value)?)?)
}

/// Rules of a preset. Object rules are limited to `mailbox` when one is given,
/// and directory lookup to the owner's own directory for the receive-only preset.
pub fn rules(
    preset: &str,
    mailbox: Option<&str>,
    identity: Option<&str>,
) -> Outcome<Vec<CapabilityRule>> {
    let observe = || -> Outcome<Vec<CapabilityRule>> {
        Ok(vec![
            rule(C::NetworkObserve, K::Node, None)?,
            rule(C::InterfaceRead, K::Interface, None)?,
            rule(C::PathRead, K::Path, None)?,
        ])
    };
    let receive = |resolve: CapabilityRule| -> Outcome<Vec<CapabilityRule>> {
        Ok(vec![
            rule(C::ObjectList, K::Mailbox, mailbox)?,
            rule(C::ObjectTransfer, K::Mailbox, mailbox)?,
            resolve,
        ])
    };
    let resolve = |id| rule(C::DirectoryResolve, K::Mailbox, id);
    match preset {
        "observe" => observe(),
        "receive" => {
            // A directory can be looked up by mailbox or by identity.
            let mut own = resolve(mailbox.or(identity))?;
            if let (Some(name), Some(id)) = (mailbox, identity)
                && name != id
            {
                own.resources.extend(resolve(Some(id))?.resources);
            }
            receive(own)
        }
        "messaging" | "manage" => {
            let mut all = observe()?;
            all.extend(receive(resolve(None)?)?);
            all.push(rule(C::ObjectSend, K::Mailbox, None)?);
            all.push(rule(C::ServiceRead, K::Service, None)?);
            all.push(rule(C::AccessRequest, K::Node, Some("node"))?);
            if preset == "manage" {
                all.push(rule(C::InterfaceConfigure, K::Interface, None)?);
                all.push(rule(C::RadioRead, K::Radio, None)?);
                all.push(rule(C::RadioConfigure, K::Radio, None)?);
                all.push(rule(C::DirectoryPublish, K::Mailbox, mailbox)?);
            }
            Ok(all)
        }
        _ => Err(Failure::invalid("unknown access preset")),
    }
}

/// `capability:kind[:resource]` arguments for `quantlinks-access approve`.
pub fn arguments(rules: &[CapabilityRule]) -> Outcome<Vec<String>> {
    let mut out = Vec::new();
    for rule in rules {
        let capability = name(&rule.capability)?;
        for selector in &rule.resources {
            let mut text = format!("{capability}:{}", name(&selector.kind)?);
            if let Some(id) = &selector.id {
                text.push(':');
                text.push_str(id.as_str());
            }
            out.push(text);
        }
    }
    Ok(out)
}

/// The one mailbox a grant is limited to, if it names exactly one.
pub fn only_mailbox(rules: &[CapabilityRule]) -> Option<String> {
    let mut found: Vec<&str> = rules
        .iter()
        .filter(|held| held.capability == C::ObjectList)
        .flat_map(|held| &held.resources)
        .filter_map(|selector| selector.id.as_ref().map(ResourceId::as_str))
        .collect();
    found.sort_unstable();
    found.dedup();
    (found.len() == 1).then(|| found[0].to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn presets_are_valid_and_bounded() {
        for preset in PRESETS {
            for (mailbox, identity) in [(None, None), (Some("inbox"), Some("ab12"))] {
                let set = rules(preset, mailbox, identity).unwrap();
                assert!(set.len() > 1 && set.len() <= 16);
                set.iter().for_each(|entry| entry.validate().unwrap());
            }
        }
        assert!(rules("root", None, None).is_err());
    }

    #[test]
    fn receive_only_is_scoped() {
        let set = rules("receive", Some("inbox"), Some("abc")).unwrap();
        assert_eq!(
            arguments(&set).unwrap(),
            [
                "object-list:mailbox:inbox",
                "object-transfer:mailbox:inbox",
                "directory-resolve:mailbox:inbox",
                "directory-resolve:mailbox:abc"
            ]
        );
        assert_eq!(only_mailbox(&set).as_deref(), Some("inbox"));
        assert!(!set.iter().any(|r| r.capability == C::ObjectSend));
    }
}
