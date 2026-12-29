// SPDX-FileCopyrightText: 2026 mesh-client contributors
// SPDX-License-Identifier: GPL-3.0-or-later
//! Quantlinks sidecar for mesh-client. The Electron main process speaks one
//! bounded JSON object per line over stdin/stdout. Replies carry the request
//! `id`; unsolicited lines carry an `event`. Keys, grants, and device
//! decryption stay in this process and its user-only state directory.

mod control;
mod identity;
mod media;
mod presets;
mod session;
mod store;
mod transfers;

use std::io::{self, BufRead, Read, Write};
use std::path::PathBuf;
use std::sync::mpsc::{Sender, channel};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use control::Control;
use session::{Core, lock};
use store::{Failure, Outcome};
use transfers::Transfers;

const MAX_LINE: u64 = 1024 * 1024;

#[derive(Debug, Deserialize)]
struct Command {
    id: u64,
    method: String,
    #[serde(default)]
    params: Value,
}

#[derive(Clone)]
pub struct Output(Arc<Mutex<io::Stdout>>);

impl Output {
    fn write(&self, value: &Value) {
        let mut out = lock(&self.0);
        if writeln!(out, "{value}").and_then(|()| out.flush()).is_err() {
            // The host is gone.
            std::process::exit(0);
        }
    }

    pub fn event<T: Serialize>(&self, name: &str, data: &T) {
        self.write(&json!({"event": name, "data": data}));
    }

    fn reply(&self, id: u64, outcome: Outcome<Value>) {
        self.write(&match outcome {
            Ok(result) => json!({"id": id, "ok": true, "result": result}),
            Err(error) => {
                json!({"id": id, "ok": false, "code": error.code, "error": error.message})
            }
        });
    }
}

/// Reads one line without buffering more than `limit` bytes.
fn next_line(input: &mut impl BufRead, limit: u64) -> io::Result<Option<Vec<u8>>> {
    let mut line = Vec::new();
    let read = input.by_ref().take(limit).read_until(b'\n', &mut line)?;
    if read == 0 {
        return Ok(None);
    }
    if line.last() != Some(&b'\n') && read as u64 == limit {
        return Err(io::Error::other("command line is too long"));
    }
    Ok(Some(line))
}

fn worker(
    out: Output,
    mut handle: impl FnMut(&str, Value) -> Outcome<Value> + Send + 'static,
) -> Sender<Command> {
    let (sender, inbox) = channel::<Command>();
    thread::spawn(move || {
        for command in inbox {
            out.reply(command.id, handle(&command.method, command.params));
        }
    });
    sender
}

#[derive(Deserialize)]
struct TransferRef {
    id: String,
}

/// Commands answered at once, even while a session is busy.
fn immediate(method: &str) -> bool {
    matches!(
        method,
        "status" | "transfers" | "pauseTransfer" | "resumeTransfer" | "discardTransfer"
    )
}

fn answer_now(core: &Core, transfers: &Transfers, method: &str, params: Value) -> Outcome<Value> {
    match method {
        "status" => return control::status_view(core),
        "transfers" => return Ok(json!({"transfers": transfers.list()})),
        _ => {}
    }
    let TransferRef { id } = serde_json::from_value(params)?;
    match method {
        "pauseTransfer" => transfers.cancel(&id)?,
        "discardTransfer" => transfers.discard(&id)?,
        _ => return Ok(serde_json::to_value(transfers.resume(&id)?)?),
    }
    Ok(json!({}))
}

/// Announces revocation learned by the SDK's background watch.
fn watch_revocation(core: Arc<Core>, out: Output) {
    thread::spawn(move || {
        let mut told = None;
        loop {
            thread::sleep(Duration::from_millis(500));
            let generation = core.generation();
            if told == Some(generation) {
                continue;
            }
            if let Some(stored) = core.installed()
                && core.revoked(&stored.grant).unwrap_or(false)
            {
                told = Some(generation);
                let epoch = core.state.epoch(&stored.grant).unwrap_or(0);
                out.event("revoked", &json!({"epoch": epoch}));
            }
        }
    });
}

fn serve(dir: PathBuf) -> Outcome<()> {
    let core = Arc::new(Core::open(dir)?);
    let out = Output(Arc::new(Mutex::new(io::stdout())));
    let transfers = Transfers::start(Arc::clone(&core), out.clone())?;
    watch_revocation(Arc::clone(&core), out.clone());
    let mut control = Control::new(Arc::clone(&core), Arc::clone(&transfers));
    let control = worker(out.clone(), move |method, params| {
        control.handle(method, params)
    });
    let mut media = media::Media::default();
    let shared = Arc::clone(&core);
    let media = worker(out.clone(), move |method, params| {
        let outcome = media.handle(&shared, method, params);
        if outcome.as_ref().is_err_and(|error| error.code == "revoked") {
            media.release();
        }
        outcome
    });

    let mut input = io::stdin().lock();
    while let Some(line) = next_line(&mut input, MAX_LINE)? {
        if line.trim_ascii().is_empty() {
            continue;
        }
        let command: Command = match serde_json::from_slice(&line) {
            Ok(command) => command,
            Err(error) => {
                out.reply(0, Err(error.into()));
                continue;
            }
        };
        if immediate(&command.method) {
            out.reply(
                command.id,
                answer_now(&core, &transfers, &command.method, command.params),
            );
            continue;
        }
        let target = if media::serves(&command.method) {
            &media
        } else {
            &control
        };
        target
            .send(command)
            .map_err(|_| Failure::new("internal", "worker stopped"))?;
    }
    Ok(())
}

fn main() {
    // nosemgrep: rust.lang.security.args.args -- argv only selects the user state directory; Electron main passes fixed arguments and no security decision trusts argv[0].
    let args: Vec<String> = std::env::args().skip(1).collect();
    let result = match args.as_slice() {
        [flag] if flag == "--version" => writeln!(
            io::stdout(),
            "mesh-client-quantlinks {}",
            env!("CARGO_PKG_VERSION")
        )
        .map_err(Failure::from),
        [flag, dir] if flag == "--state-dir" => serve(PathBuf::from(dir)),
        _ => Err(Failure::invalid(
            "usage: mesh-client-quantlinks --state-dir DIR",
        )),
    };
    if let Err(error) = result {
        eprintln!("quantlinks-sidecar: {}", error.message);
        std::process::exit(2);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch() -> (tempfile::TempDir, PathBuf) {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("state");
        (root, dir)
    }

    #[test]
    fn lines_are_bounded() {
        let mut input: &[u8] = b"abc\n0123456789\n";
        assert_eq!(next_line(&mut input, 8).unwrap().unwrap(), b"abc\n");
        assert!(next_line(&mut input, 8).is_err());
    }

    #[test]
    fn keys_persist_and_commands_need_pairing() {
        let (_root, dir) = scratch();
        let first = control::status_view(&Core::open(dir.clone()).unwrap()).unwrap();
        let core = Arc::new(Core::open(dir.clone()).unwrap());
        assert_eq!(control::status_view(&core).unwrap(), first);
        assert!(first["grant"].is_null());
        let out = Output(Arc::new(Mutex::new(io::stdout())));
        let transfers = Transfers::start(Arc::clone(&core), out).unwrap();
        let mut control = Control::new(core, transfers);
        let error = control
            .handle("listObjects", json!({"mailbox": "a"}))
            .unwrap_err();
        assert_eq!(error.code, "unpaired");
        let made = control
            .handle("enrollRequest", json!({"deviceId": "laptop"}))
            .unwrap();
        assert!(made["identity"]["fingerprint"].is_string());
        assert!(made["request"].as_str().unwrap().contains("laptop"));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn interrupted_transfers_come_back_paused() {
        let (_root, dir) = scratch();
        let core = Arc::new(Core::open(dir.clone()).unwrap());
        let held = Transfers::path_in(&core);
        store::private_dir(&held).unwrap();
        let object = net_access::ObjectId::from_bytes(vec![7; 48]).unwrap();
        let id = transfers::id_of(&object);
        store::save(
            &held.join(format!("{id}.json")),
            &json!({"id": id, "direction": "download", "state": "running", "objectId": object,
                "mailbox": "m", "mode": "personal-endpoint", "done": 5, "total": 10, "resumedFrom": 0}),
        )
        .unwrap();
        let out = Output(Arc::new(Mutex::new(io::stdout())));
        let transfers = Transfers::start(core, out).unwrap();
        assert_eq!(transfers.list()[0].state, transfers::State::Paused);
        transfers.discard(&id).unwrap();
        assert!(transfers.list().is_empty());
        std::fs::remove_dir_all(dir).unwrap();
    }
}
