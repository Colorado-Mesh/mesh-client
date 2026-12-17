//! rrcd-compatible RRC hub slash commands and moderation.

use std::collections::HashSet;

use super::rrc_hub_protocol::{HubAction, HubRoomState, RrcHubCore};
use super::rrc_hub_state::{
    DEFAULT_RRC_HUB_VERSION, MAX_RRC_HUB_HASH_LIST, MAX_RRC_HUB_ROOMS,
    MAX_RRC_HUB_ROOMS_PER_IDENTITY, normalize_room_key, normalize_room_topic,
};

fn emit_room_notice_with_issuer(
    core: &mut RrcHubCore,
    actions: &mut Vec<HubAction>,
    issuer: [u8; 16],
    room: &str,
    text: &str,
) {
    let members = core.room_members(room);
    let issuer_is_member = members.contains(&issuer);
    for other in members {
        emit_notice(core, actions, other, Some(room), text);
    }
    if !issuer_is_member {
        emit_notice(core, actions, issuer, Some(room), text);
    }
}

fn room_hash_set_can_add(
    core: &RrcHubCore,
    room: &str,
    hash: [u8; 16],
    select: impl Fn(&HubRoomState) -> &HashSet<[u8; 16]>,
) -> bool {
    let Some(state) = core.room_state_snapshot(room) else {
        return true;
    };
    let set = select(&state);
    set.contains(&hash) || set.len() < MAX_RRC_HUB_HASH_LIST
}

fn room_ops_can_add(core: &RrcHubCore, room: &str, hash: [u8; 16]) -> bool {
    let Some(state) = core.room_state_snapshot(room) else {
        return true;
    };
    state.founder == Some(hash)
        || state.ops.contains(&hash)
        || state.ops.len() < MAX_RRC_HUB_HASH_LIST
}

fn room_invites_can_add(core: &RrcHubCore, room: &str, hash: [u8; 16]) -> bool {
    let Some(state) = core.room_state_snapshot(room) else {
        return true;
    };
    state.invited.contains_key(&hash) || state.invited.len() < MAX_RRC_HUB_HASH_LIST
}

fn emit_notice(
    core: &mut RrcHubCore,
    actions: &mut Vec<HubAction>,
    link_id: [u8; 16],
    room: Option<&str>,
    text: &str,
) {
    core.emit_notice(actions, link_id, room, text);
}

fn emit_error(
    core: &mut RrcHubCore,
    actions: &mut Vec<HubAction>,
    link_id: [u8; 16],
    room: Option<&str>,
    text: &str,
) {
    core.emit_error(actions, link_id, room, text);
}

fn peer_for_link(core: &RrcHubCore, link_id: [u8; 16]) -> [u8; 16] {
    core.sessions
        .get(&link_id)
        .and_then(|session| session.peer_identity)
        .unwrap_or([0u8; 16])
}

pub fn handle_operator_command(
    core: &mut RrcHubCore,
    link_id: [u8; 16],
    room: Option<&str>,
    text: &str,
    actions: &mut Vec<HubAction>,
) -> bool {
    let cmdline = text.trim();
    if !cmdline.starts_with('/') {
        return false;
    }
    let parts: Vec<&str> = cmdline[1..]
        .split_whitespace()
        .filter(|p| !p.is_empty())
        .collect();
    let Some(cmd) = parts.first().map(|p| p.to_ascii_lowercase()) else {
        return false;
    };
    let peer = peer_for_link(core, link_id);

    match cmd.as_str() {
        "reload" => {
            if !core.is_server_op(peer) {
                emit_error(core, actions, link_id, None, "not authorized");
                return true;
            }
            actions.push(HubAction::ReloadStore { link_id });
            true
        }
        "stats" => {
            if !core.is_server_op(peer) {
                emit_error(core, actions, link_id, None, "not authorized");
                return true;
            }
            let text = format_stats(core);
            core.emit_notice_smart(actions, link_id, None, &text, "notice");
            true
        }
        "list" => {
            let mut rooms: Vec<(String, Option<String>)> = Vec::new();
            for (name, state) in &core.rooms {
                if state.registered && !state.private {
                    rooms.push((name.clone(), state.topic.clone()));
                }
            }
            for (name, cfg) in &core.registry {
                if !core.rooms.contains_key(name) && !cfg.private {
                    rooms.push((name.clone(), cfg.topic.clone()));
                }
            }
            rooms.sort_by(|a, b| a.0.cmp(&b.0));
            let body = if rooms.is_empty() {
                "No public rooms registered".to_string()
            } else {
                let mut lines = vec!["Registered public rooms:".to_string()];
                for (name, topic) in rooms {
                    match topic {
                        Some(topic) if !topic.is_empty() => {
                            lines.push(format!("  {name} - {topic}"));
                        }
                        _ => lines.push(format!("  {name}")),
                    }
                }
                lines.join("\n")
            };
            core.emit_notice_smart(actions, link_id, None, &body, "notice");
            true
        }
        "who" | "names" => {
            let target_room = parts.get(1).copied().or(room).unwrap_or("");
            if target_room.is_empty() {
                emit_notice(core, actions, link_id, None, "usage: /who [room]");
                return true;
            }
            let r = match core.normalize_room(target_room) {
                Ok(r) => r,
                Err(error) => {
                    emit_notice(core, actions, link_id, None, &format!("bad room: {error}"));
                    return true;
                }
            };
            if core.room_state_get(&r).is_some_and(|state| state.private)
                && !core.is_server_op(peer)
            {
                emit_notice(
                    core,
                    actions,
                    link_id,
                    None,
                    &format!("room {r} is private"),
                );
                return true;
            }
            let mut members: Vec<String> = core
                .room_members(&r)
                .into_iter()
                .filter_map(|member| {
                    let session = core.sessions.get(&member)?;
                    let ident = session
                        .peer_identity
                        .map_or_else(|| "?".into(), hex::encode);
                    Some(
                        match session.nickname.as_deref().filter(|nick| !nick.is_empty()) {
                            Some(nick) => format!("{nick} ({})", &ident[..12.min(ident.len())]),
                            None => ident,
                        },
                    )
                })
                .collect();
            members.sort();
            let body = format!(
                "members in {r}: {}",
                if members.is_empty() {
                    "(none)".to_string()
                } else {
                    members.join(", ")
                }
            );
            core.emit_notice_smart(actions, link_id, None, &body, "notice");
            true
        }
        "kick" => {
            if parts.len() < 3 {
                emit_notice(
                    core,
                    actions,
                    link_id,
                    None,
                    "usage: /kick <room> <nick|hashprefix>",
                );
                return true;
            }
            let r = match core.normalize_room(parts[1]) {
                Ok(r) => r,
                Err(error) => {
                    emit_notice(core, actions, link_id, room, &format!("bad room: {error}"));
                    return true;
                }
            };
            if !core.is_room_op(&r, peer) {
                emit_error(core, actions, link_id, Some(&r), "not authorized");
                return true;
            }
            let target = parts[2];
            let Some(target_link) = core.find_target_link(target, Some(&r)) else {
                let all = core.resolve_target_links(target, Some(&r));
                let text = core.format_ambiguous_targets(target, &all);
                emit_notice(core, actions, link_id, room, &text);
                return true;
            };
            let target_in_room = core
                .sessions
                .get(&target_link)
                .is_some_and(|session| session.rooms.contains(&r));
            if !target_in_room {
                emit_notice(core, actions, link_id, room, "target not in room");
                return true;
            }
            let kick_error = format!("kicked from {r}");
            core.remove_link_from_room(&r, target_link, Some(&kick_error), actions);
            emit_notice(
                core,
                actions,
                link_id,
                room,
                &format!("kicked {target} from {r}"),
            );
            true
        }
        "kline" => {
            if !core.is_server_op(peer) {
                emit_error(core, actions, link_id, None, "not authorized");
                return true;
            }
            if parts.len() < 2 {
                emit_notice(
                    core,
                    actions,
                    link_id,
                    None,
                    "usage: /kline add|del|list [nick|hashprefix|hash]",
                );
                return true;
            }
            let op = parts[1].to_ascii_lowercase();
            if op == "list" {
                let items = core.banned_hex();
                let body = format!(
                    "klines: {}",
                    if items.is_empty() {
                        "(none)".to_string()
                    } else {
                        items.join(", ")
                    }
                );
                emit_notice(core, actions, link_id, None, &body);
                return true;
            }
            if op != "add" && op != "del" {
                emit_notice(
                    core,
                    actions,
                    link_id,
                    None,
                    "usage: /kline add|del|list [nick|hashprefix|hash]",
                );
                return true;
            }
            if parts.len() < 3 {
                emit_notice(
                    core,
                    actions,
                    link_id,
                    None,
                    &format!("usage: /kline {op} <nick|hashprefix|hash>"),
                );
                return true;
            }
            let target = parts[2];
            if op == "add" {
                if let Some(target_link) = core.find_target_link(target, None) {
                    if let Some(ph) = core
                        .sessions
                        .get(&target_link)
                        .and_then(|session| session.peer_identity)
                    {
                        if !core.can_add_ban(ph) {
                            emit_error(core, actions, link_id, None, "too_many_entries: banned");
                            return true;
                        }
                        core.add_ban(ph);
                        core.reconcile_moderation_records_now();
                    }
                    actions.push(HubAction::CloseLink {
                        link_id: target_link,
                    });
                    emit_notice(
                        core,
                        actions,
                        link_id,
                        None,
                        &format!("kline added for {target}"),
                    );
                    return true;
                }
                let all_matches = core.resolve_target_links(target, None);
                if !all_matches.is_empty() {
                    let text = core.format_ambiguous_targets(target, &all_matches);
                    emit_notice(core, actions, link_id, None, &text);
                    return true;
                }
                let Ok(hash) = super::rrc_hub_state::normalize_identity_hash(target) else {
                    emit_notice(
                        core,
                        actions,
                        link_id,
                        None,
                        &format!("bad identity hash: {target}"),
                    );
                    return true;
                };
                if let Ok(bytes) = hex::decode(&hash)
                    && let Ok(peer_hash) = <[u8; 16]>::try_from(bytes.as_slice())
                {
                    if !core.can_add_ban(peer_hash) {
                        emit_error(core, actions, link_id, None, "too_many_entries: banned");
                        return true;
                    }
                    core.add_ban(peer_hash);
                    core.reconcile_moderation_records_now();
                    emit_notice(
                        core,
                        actions,
                        link_id,
                        None,
                        &format!("kline added for {hash}"),
                    );
                }
                return true;
            }
            let Ok(hash) = super::rrc_hub_state::normalize_identity_hash(target) else {
                emit_notice(
                    core,
                    actions,
                    link_id,
                    None,
                    &format!("bad identity hash: {target}"),
                );
                return true;
            };
            if let Ok(bytes) = hex::decode(&hash)
                && let Ok(peer_hash) = <[u8; 16]>::try_from(bytes.as_slice())
            {
                if core.remove_ban(peer_hash) {
                    core.reconcile_moderation_records_now();
                    emit_notice(
                        core,
                        actions,
                        link_id,
                        None,
                        &format!("kline removed for {hash}"),
                    );
                } else {
                    emit_notice(core, actions, link_id, None, &format!("not klined: {hash}"));
                }
            }
            true
        }
        "register" => {
            if parts.len() < 2 {
                emit_notice(core, actions, link_id, None, "usage: /register <room>");
                return true;
            }
            let r = match core.normalize_room(parts[1]) {
                Ok(r) => r,
                Err(error) => {
                    emit_notice(core, actions, link_id, None, &format!("bad room: {error}"));
                    return true;
                }
            };
            let present = room
                .is_some_and(|room| core.normalize_room(room).ok().as_deref() == Some(r.as_str()))
                && core
                    .sessions
                    .get(&link_id)
                    .is_some_and(|session| session.rooms.contains(&r));
            if !present {
                emit_notice(
                    core,
                    actions,
                    link_id,
                    room,
                    "must be present in the room to register it",
                );
                return true;
            }
            let founder = core.room_state_ensure(&r).founder;
            if founder != Some(peer) {
                emit_error(
                    core,
                    actions,
                    link_id,
                    Some(&r),
                    "only the room founder can register",
                );
                return true;
            }
            if !core.registry.contains_key(&r) && core.registry.len() >= MAX_RRC_HUB_ROOMS {
                emit_error(core, actions, link_id, Some(&r), "too_many_rooms");
                return true;
            }
            if !core.registry.contains_key(&r) {
                let peer_hex = hex::encode(peer);
                let registration_count = core
                    .registry
                    .values()
                    .filter(|cfg| {
                        cfg.founder
                            .as_deref()
                            .is_some_and(|founder| founder.eq_ignore_ascii_case(&peer_hex))
                    })
                    .count();
                if registration_count >= MAX_RRC_HUB_ROOMS_PER_IDENTITY {
                    emit_error(core, actions, link_id, Some(&r), "too_many_rooms");
                    return true;
                }
            }
            {
                let state = core.room_state_ensure(&r);
                state.registered = true;
                state.no_outside_msgs = true;
                state.topic_ops_only = true;
            }
            core.room_touch(&r);
            core.room_persist_state(&r);
            emit_notice(
                core,
                actions,
                link_id,
                room,
                &format!("registered room {r}"),
            );
            true
        }
        "unregister" => {
            if parts.len() < 2 {
                emit_notice(core, actions, link_id, None, "usage: /unregister <room>");
                return true;
            }
            let r = match core.normalize_room(parts[1]) {
                Ok(r) => r,
                Err(error) => {
                    emit_notice(core, actions, link_id, None, &format!("bad room: {error}"));
                    return true;
                }
            };
            let present = room
                .is_some_and(|room| core.normalize_room(room).ok().as_deref() == Some(r.as_str()))
                && core
                    .sessions
                    .get(&link_id)
                    .is_some_and(|session| session.rooms.contains(&r));
            if !present {
                emit_notice(
                    core,
                    actions,
                    link_id,
                    room,
                    "must be present in the room to unregister it",
                );
                return true;
            }
            let founder = core.room_state_ensure(&r).founder;
            if founder != Some(peer) {
                emit_error(
                    core,
                    actions,
                    link_id,
                    Some(&r),
                    "only the room founder can unregister",
                );
                return true;
            }
            if !core.room_state_ensure(&r).registered {
                emit_notice(
                    core,
                    actions,
                    link_id,
                    room,
                    &format!("room {r} is not registered"),
                );
                return true;
            }
            core.room_state_ensure(&r).registered = false;
            core.registry.remove(&r);
            core.room_touch(&r);
            if core.room_members(&r).is_empty() {
                core.rooms.remove(&r);
            }
            core.room_persist_state(&r);
            core.mark_persist_dirty();
            emit_notice(
                core,
                actions,
                link_id,
                room,
                &format!("unregistered room {r}"),
            );
            true
        }
        "topic" => {
            if parts.len() < 2 {
                emit_notice(core, actions, link_id, None, "usage: /topic <room> [topic]");
                return true;
            }
            let r = match core.normalize_room(parts[1]) {
                Ok(r) => r,
                Err(error) => {
                    emit_notice(core, actions, link_id, None, &format!("bad room: {error}"));
                    return true;
                }
            };
            if parts.len() == 2 {
                if !core.room_read_allowed(&r, link_id, peer) {
                    emit_notice(
                        core,
                        actions,
                        link_id,
                        None,
                        &format!("room {r} is private"),
                    );
                    return true;
                }
                let topic = core.room_topic(&r).unwrap_or_else(|| "(none)".into());
                emit_notice(
                    core,
                    actions,
                    link_id,
                    room,
                    &format!("topic for {r}: {topic}"),
                );
                return true;
            }
            if !core.room_exists(&r) {
                emit_notice(core, actions, link_id, room, &format!("no such room: {r}"));
                return true;
            }
            if !core.is_room_op(&r, peer)
                && core
                    .room_state_snapshot(&r)
                    .is_some_and(|state| state.topic_ops_only)
            {
                emit_error(core, actions, link_id, Some(&r), "not authorized (+t)");
                return true;
            }
            let topic = match normalize_room_topic(&parts[2..].join(" ")) {
                Ok(topic) => topic,
                Err(error) => {
                    emit_error(core, actions, link_id, Some(&r), &error);
                    return true;
                }
            };
            {
                let state = core.room_state_ensure(&r);
                state.topic = topic.clone();
            }
            core.room_touch(&r);
            core.room_persist_state(&r);
            let shown = topic.as_deref().unwrap_or("(cleared)");
            let notice = format!("topic for {r} is now: {shown}");
            emit_room_notice_with_issuer(core, actions, link_id, &r, &notice);
            true
        }
        "op" | "deop" | "voice" | "devoice" => {
            if parts.len() < 3 {
                emit_notice(
                    core,
                    actions,
                    link_id,
                    None,
                    &format!("usage: /{cmd} <room> <nick|hashprefix|hash>"),
                );
                return true;
            }
            let r = match core.normalize_room(parts[1]) {
                Ok(r) => r,
                Err(error) => {
                    emit_notice(core, actions, link_id, None, &format!("bad room: {error}"));
                    return true;
                }
            };
            if !core.is_room_op(&r, peer) {
                emit_error(core, actions, link_id, Some(&r), "not authorized");
                return true;
            }
            if !core.room_exists(&r) {
                emit_error(core, actions, link_id, Some(&r), "no such room");
                return true;
            }
            let (target_hash, all_matches) =
                core.resolve_identity_hash_with_matches(parts[2], Some(&r));
            let Some(target_hash) = target_hash else {
                let text = core.format_ambiguous_targets(parts[2], &all_matches);
                emit_notice(core, actions, link_id, room, &text);
                return true;
            };
            let capacity_ok = match cmd.as_str() {
                "op" => room_ops_can_add(core, &r, target_hash),
                "voice" => room_hash_set_can_add(core, &r, target_hash, |s| &s.voiced),
                _ => true,
            };
            if !capacity_ok {
                emit_error(core, actions, link_id, Some(&r), "too_many_entries");
                return true;
            }
            let founder = core.room_state_ensure(&r).founder;
            let notice = match cmd.as_str() {
                "op" => {
                    let state = core.room_state_ensure(&r);
                    if state.founder != Some(target_hash) {
                        state.ops.insert(target_hash);
                    }
                    format!("op granted in {r}")
                }
                "deop" => {
                    if founder == Some(target_hash) {
                        emit_notice(core, actions, link_id, room, "cannot deop founder");
                        return true;
                    }
                    core.room_state_ensure(&r).ops.remove(&target_hash);
                    format!("op removed in {r}")
                }
                "voice" => {
                    core.room_state_ensure(&r).voiced.insert(target_hash);
                    format!("voice granted in {r}")
                }
                _ => {
                    core.room_state_ensure(&r).voiced.remove(&target_hash);
                    format!("voice removed in {r}")
                }
            };
            core.room_touch(&r);
            core.room_persist_state(&r);
            emit_notice(core, actions, link_id, room, &notice);
            true
        }
        "mode" => {
            handle_mode(core, link_id, room, &parts, peer, actions);
            true
        }
        "ban" => {
            handle_ban(core, link_id, room, &parts, peer, actions);
            true
        }
        "invite" => {
            handle_invite(core, link_id, room, &parts, peer, actions);
            true
        }
        _ => false,
    }
}

fn handle_mode(
    core: &mut RrcHubCore,
    link_id: [u8; 16],
    room: Option<&str>,
    parts: &[&str],
    peer: [u8; 16],
    actions: &mut Vec<HubAction>,
) {
    if parts.len() < 3 {
        emit_notice(
            core,
            actions,
            link_id,
            None,
            "usage: /mode <room> (+m|-m|+i|-i|+t|-t|+n|-n|+p|-p|+k|-k|+r|-r) [key] | /mode <room> (+o|-o|+v|-v) <nick|hashprefix|hash>",
        );
        return;
    }
    let r = match core.normalize_room(parts[1]) {
        Ok(r) => r,
        Err(error) => {
            emit_notice(core, actions, link_id, None, &format!("bad room: {error}"));
            return;
        }
    };
    if !core.is_room_op(&r, peer) {
        emit_error(core, actions, link_id, Some(&r), "not authorized");
        return;
    }
    if !core.room_exists(&r) {
        emit_error(core, actions, link_id, Some(&r), "no such room");
        return;
    }
    let flag = parts[2].trim().to_ascii_lowercase();
    let mut broadcast_mode = true;
    match flag.as_str() {
        "+m" | "-m" => core.room_state_ensure(&r).moderated = flag == "+m",
        "+i" | "-i" => core.room_state_ensure(&r).invite_only = flag == "+i",
        "+t" | "-t" => core.room_state_ensure(&r).topic_ops_only = flag == "+t",
        "+n" | "-n" => core.room_state_ensure(&r).no_outside_msgs = flag == "+n",
        "+p" | "-p" => core.room_state_ensure(&r).private = flag == "+p",
        "+k" | "-k" => {
            if flag == "+k" {
                if parts.len() < 4 {
                    emit_notice(core, actions, link_id, room, "usage: /mode <room> +k <key>");
                    return;
                }
                let key = match normalize_room_key(&parts[3..].join(" ")) {
                    Ok(Some(key)) => key,
                    Ok(None) => {
                        emit_notice(core, actions, link_id, room, "key must not be empty");
                        return;
                    }
                    Err(error) => {
                        emit_error(core, actions, link_id, Some(&r), &error);
                        return;
                    }
                };
                core.room_state_ensure(&r).key = Some(key);
            } else {
                core.room_state_ensure(&r).key = None;
            }
        }
        "+r" | "-r" => {
            emit_notice(
                core,
                actions,
                link_id,
                room,
                "use /register or /unregister to change +r",
            );
            return;
        }
        "+o" | "-o" | "+v" | "-v" => {
            broadcast_mode = false;
            if parts.len() < 4 {
                emit_notice(
                    core,
                    actions,
                    link_id,
                    room,
                    "usage: /mode <room> (+o|-o|+v|-v) <nick|hashprefix|hash>",
                );
                return;
            }
            let (target_hash, all_matches) =
                core.resolve_identity_hash_with_matches(parts[3], Some(&r));
            let Some(target_hash) = target_hash else {
                let text = core.format_ambiguous_targets(parts[3], &all_matches);
                emit_notice(core, actions, link_id, room, &text);
                return;
            };
            let capacity_ok = match flag.as_str() {
                "+o" => room_ops_can_add(core, &r, target_hash),
                "+v" => room_hash_set_can_add(core, &r, target_hash, |s| &s.voiced),
                _ => true,
            };
            if !capacity_ok {
                emit_error(core, actions, link_id, Some(&r), "too_many_entries");
                return;
            }
            let founder = core.room_state_ensure(&r).founder;
            if flag == "+o" || flag == "-o" {
                if flag == "-o" && founder == Some(target_hash) {
                    emit_notice(core, actions, link_id, room, "cannot deop founder");
                    return;
                }
                if flag == "+o" {
                    let state = core.room_state_ensure(&r);
                    if state.founder != Some(target_hash) {
                        state.ops.insert(target_hash);
                    }
                } else {
                    core.room_state_ensure(&r).ops.remove(&target_hash);
                }
            } else if flag == "+v" {
                core.room_state_ensure(&r).voiced.insert(target_hash);
            } else {
                core.room_state_ensure(&r).voiced.remove(&target_hash);
            }
            core.room_touch(&r);
            core.room_persist_state(&r);
            let short_hash = hex::encode(target_hash);
            let text = format!("mode for {r} is now: {flag} {}", &short_hash[..12]);
            emit_room_notice_with_issuer(core, actions, link_id, &r, &text);
        }
        _ => {
            emit_notice(
                core,
                actions,
                link_id,
                room,
                "supported modes: +m -m +i -i +k -k +t -t +n -n +p -p +r -r +o -o +v -v",
            );
            return;
        }
    }
    if broadcast_mode {
        core.room_touch(&r);
        core.room_persist_state(&r);
        core.broadcast_room_mode(&r, link_id, actions);
    }
}

fn handle_ban(
    core: &mut RrcHubCore,
    link_id: [u8; 16],
    room: Option<&str>,
    parts: &[&str],
    peer: [u8; 16],
    actions: &mut Vec<HubAction>,
) {
    if parts.len() < 3 {
        emit_notice(
            core,
            actions,
            link_id,
            None,
            "usage: /ban <room> add|del|list [nick|hashprefix|hash]",
        );
        return;
    }
    let r = match core.normalize_room(parts[1]) {
        Ok(r) => r,
        Err(error) => {
            emit_notice(core, actions, link_id, None, &format!("bad room: {error}"));
            return;
        }
    };
    let op = parts[2].trim().to_ascii_lowercase();
    if op == "list" {
        if !core.room_read_allowed(&r, link_id, peer) {
            emit_notice(
                core,
                actions,
                link_id,
                room,
                &format!("room {r} is private"),
            );
            return;
        }
        let mut items: Vec<String> = core.room_bans(&r).into_iter().map(hex::encode).collect();
        items.sort();
        let body = if items.is_empty() {
            format!("no bans in {r}")
        } else {
            format!("bans in {r}: {}", items.join(", "))
        };
        emit_notice(core, actions, link_id, room, &body);
        return;
    }
    if op != "add" && op != "del" {
        emit_notice(
            core,
            actions,
            link_id,
            room,
            "usage: /ban <room> add|del|list [nick|hashprefix|hash]",
        );
        return;
    }
    if parts.len() < 4 {
        emit_notice(
            core,
            actions,
            link_id,
            room,
            &format!("usage: /ban {r} {op} <nick|hashprefix|hash>"),
        );
        return;
    }
    if !core.is_room_op(&r, peer) {
        emit_error(core, actions, link_id, Some(&r), "not authorized");
        return;
    }
    if !core.room_exists(&r) {
        emit_error(core, actions, link_id, Some(&r), "no such room");
        return;
    }
    let (target_hash, all_matches) = core.resolve_identity_hash_with_matches(parts[3], Some(&r));
    let Some(target_hash) = target_hash else {
        let text = core.format_ambiguous_targets(parts[3], &all_matches);
        emit_notice(core, actions, link_id, room, &text);
        return;
    };
    if op == "add" {
        if !room_hash_set_can_add(core, &r, target_hash, |s| &s.bans) {
            emit_error(core, actions, link_id, Some(&r), "too_many_entries");
            return;
        }
        core.room_state_ensure(&r).bans.insert(target_hash);
        core.reconcile_moderation_records_now();
        core.room_touch(&r);
        core.room_persist_state(&r);
        let members = core.room_members(&r);
        let ban_error = format!("banned from {r}");
        for other in members {
            let same_peer = core
                .sessions
                .get(&other)
                .and_then(|session| session.peer_identity)
                == Some(target_hash);
            if same_peer {
                core.remove_link_from_room(&r, other, Some(&ban_error), actions);
            }
        }
        emit_notice(core, actions, link_id, room, &format!("ban added in {r}"));
    } else {
        core.room_state_ensure(&r).bans.remove(&target_hash);
        core.reconcile_moderation_records_now();
        core.room_touch(&r);
        core.room_persist_state(&r);
        emit_notice(core, actions, link_id, room, &format!("ban removed in {r}"));
    }
}

fn handle_invite(
    core: &mut RrcHubCore,
    link_id: [u8; 16],
    room: Option<&str>,
    parts: &[&str],
    peer: [u8; 16],
    actions: &mut Vec<HubAction>,
) {
    if parts.len() < 3 {
        emit_notice(
            core,
            actions,
            link_id,
            None,
            "usage: /invite <room> add|del|list [nick|hashprefix|hash]",
        );
        return;
    }
    let r = match core.normalize_room(parts[1]) {
        Ok(r) => r,
        Err(error) => {
            emit_notice(core, actions, link_id, None, &format!("bad room: {error}"));
            return;
        }
    };
    if !core.is_room_op(&r, peer) {
        emit_error(core, actions, link_id, Some(&r), "not authorized");
        return;
    }
    if !core.room_exists(&r) {
        emit_error(core, actions, link_id, Some(&r), "no such room");
        return;
    }
    let op = parts[2].trim().to_ascii_lowercase();
    let now = RrcHubCore::now_unix();
    core.room_state_ensure(&r)
        .invited
        .retain(|_, expiry| *expiry > now);
    if op == "list" {
        let mut items: Vec<String> = core
            .room_state_ensure(&r)
            .invited
            .iter()
            .filter(|(_, expiry)| **expiry > now)
            .map(|(hash, expiry)| {
                format!(
                    "{} expires_in={}s",
                    hex::encode(hash),
                    (*expiry - now).max(0.0) as i64
                )
            })
            .collect();
        items.sort();
        let body = format!(
            "invites in {r}: {}",
            if items.is_empty() {
                "(none)".to_string()
            } else {
                items.join(", ")
            }
        );
        emit_notice(core, actions, link_id, room, &body);
        return;
    }
    if op != "add" && op != "del" {
        emit_notice(
            core,
            actions,
            link_id,
            room,
            "usage: /invite <room> add|del|list [nick|hashprefix|hash]",
        );
        return;
    }
    if parts.len() < 4 {
        emit_notice(
            core,
            actions,
            link_id,
            room,
            &format!("usage: /invite {r} {op} <nick|hashprefix|hash>"),
        );
        return;
    }
    if op == "add" {
        let token = parts[3];
        let Some(target_link) = core.find_target_link(token, None) else {
            let all = core.resolve_target_links(token, None);
            let text = format!(
                "invite failed: {}",
                core.format_ambiguous_targets(token, &all)
            );
            emit_error(core, actions, link_id, Some(&r), &text);
            return;
        };
        let Some(target_hash) = core
            .sessions
            .get(&target_link)
            .and_then(|session| session.peer_identity)
        else {
            emit_error(
                core,
                actions,
                link_id,
                Some(&r),
                "invite failed: target not identified",
            );
            return;
        };
        let (is_keyed, is_invite_only) = {
            let state = core.room_state_ensure(&r);
            (
                state.key.as_deref().is_some_and(|key| !key.is_empty()),
                state.invite_only,
            )
        };
        if (is_keyed || is_invite_only) && !room_invites_can_add(core, &r, target_hash) {
            emit_error(core, actions, link_id, Some(&r), "too_many_entries");
            return;
        }
        let invite_text = if is_keyed {
            format!(
                "You have been invited to join {r}. This invite allows joining without the key (+k)."
            )
        } else {
            format!("You have been invited to join {r}.")
        };
        emit_notice(core, actions, target_link, Some(&r), &invite_text);
        if is_keyed || is_invite_only {
            let ttl = if core.config.room_invite_timeout_s > 0.0 {
                core.config.room_invite_timeout_s
            } else {
                900.0
            };
            let expiry = now + ttl;
            core.room_state_ensure(&r)
                .invited
                .insert(target_hash, expiry);
            core.room_touch(&r);
            core.room_persist_state(&r);
            emit_notice(
                core,
                actions,
                link_id,
                room,
                &format!("invite added in {r} (expires in {}s)", ttl as i64),
            );
        } else {
            emit_notice(
                core,
                actions,
                link_id,
                room,
                &format!("invite sent to {token} for {r}"),
            );
        }
        return;
    }
    let (target_hash, all_matches) = core.resolve_identity_hash_with_matches(parts[3], None);
    let Some(target_hash) = target_hash else {
        let text = core.format_ambiguous_targets(parts[3], &all_matches);
        emit_notice(core, actions, link_id, room, &text);
        return;
    };
    core.room_state_ensure(&r).invited.remove(&target_hash);
    core.room_touch(&r);
    core.room_persist_state(&r);
    emit_notice(
        core,
        actions,
        link_id,
        room,
        &format!("invite removed in {r}"),
    );
}

fn format_stats(core: &RrcHubCore) -> String {
    let uptime = core.started_monotonic.elapsed().as_secs_f64();
    let counts = core.client_counts();
    let summary = core.room_summary();
    let stats = &core.stats;
    let mut lines = Vec::new();
    lines.push(format!("rrcd {DEFAULT_RRC_HUB_VERSION} stats"));
    lines.push(format!("uptime_s={uptime:.1}"));
    lines.push(format!(
        "clients_total={} clients_identified={} clients_welcomed={}",
        counts.total, counts.identified, counts.welcomed
    ));
    lines.push(format!(
        "rooms={} memberships={}",
        summary.total, summary.memberships
    ));
    let mut top_rooms: Vec<(String, usize)> = summary
        .active
        .iter()
        .map(|room| (room.name.clone(), room.member_count))
        .collect();
    top_rooms.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    if !top_rooms.is_empty() {
        top_rooms.truncate(5);
        lines.push(format!(
            "top_rooms={}",
            top_rooms
                .iter()
                .map(|(name, count)| format!("{name}:{count}"))
                .collect::<Vec<_>>()
                .join(", ")
        ));
    }
    lines.push(format!(
        "trust: trusted={} banned={}",
        core.config.trusted_identities.len(),
        core.config.banned_identities.len()
    ));
    lines.push(format!(
        "limits: rate_limit_msgs_per_minute={} max_rooms_per_session={} max_room_name_bytes={} max_nick_bytes={}",
        core.config.rate_limit_msgs_per_minute,
        core.config.max_rooms_per_session,
        core.config.max_room_name_bytes,
        core.config.max_nick_bytes
    ));
    lines.push(format!(
        "features: ping_interval_s={} ping_timeout_s={} announce_on_start={} announce_period_s={}",
        core.config.ping_interval_s,
        core.config.ping_timeout_s,
        core.config.announce_on_start,
        core.config.announce_period_s
    ));
    lines.push(format!(
        "io: pkts_in={} pkts_bad={} bytes_in={} bytes_out={}",
        stats.pkts_in, stats.pkts_bad, stats.bytes_in, stats.bytes_out
    ));
    lines.push(format!(
        "events: joins={} parts={} msgs_fwd={} notices_fwd={} actions_fwd={} errors_sent={} rate_limited={}",
        stats.joins,
        stats.parts,
        stats.msgs_forwarded,
        stats.notices_forwarded,
        stats.actions_forwarded,
        stats.errors_sent,
        stats.rate_limited
    ));
    lines.push(format!(
        "pings: in={} out={} pongs: in={} out={}",
        stats.pings_in, stats.pings_out, stats.pongs_in, stats.pongs_out
    ));
    lines.push(format!(
        "resources: sent={} received={} rejected={} bytes_sent={} bytes_received={}",
        stats.resources_sent,
        stats.resources_received,
        stats.resources_rejected,
        stats.resource_bytes_sent,
        stats.resource_bytes_received
    ));
    lines.join("\n")
}
