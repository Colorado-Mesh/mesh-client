// SPDX-FileCopyrightText: 2026 mesh-client contributors
// SPDX-License-Identifier: GPL-3.0-or-later
//! Durable transfer queue served by one worker thread.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use net_access::{ContentMode, ObjectDocument, ObjectId, ObjectMetadata};
use net_access_client::{DownloadProgress, verify_and_save_object_with_service};
use serde::{Deserialize, Serialize};

use crate::Output;
use crate::session::{Core, Link, lock};
use crate::store::{
    Failure, Outcome, hex, load, now, private_dir, remove_optional, save, write_private,
};

const MAX_TRANSFERS: usize = 64;
const PROGRESS_EVERY: Duration = Duration::from_millis(150);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Direction {
    Download,
    Upload,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    Queued,
    Running,
    Paused,
    Failed,
    Done,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Transfer {
    pub id: String,
    pub direction: Direction,
    pub state: State,
    pub object_id: ObjectId,
    pub mailbox: String,
    pub mode: ContentMode,
    pub filename: Option<String>,
    pub media_type: Option<String>,
    pub done: u64,
    pub total: u64,
    /// Bytes already held when the latest attempt began.
    pub resumed_from: u64,
    /// Local save path of a download.
    pub destination: Option<PathBuf>,
    /// Mesh node an upload is routed to.
    pub node: Option<String>,
    pub directory_version: Option<u64>,
    pub error: Option<String>,
}

struct Entry {
    record: Transfer,
    cancel: Arc<AtomicBool>,
}

pub struct Transfers {
    dir: PathBuf,
    core: Arc<Core>,
    out: Output,
    table: Mutex<BTreeMap<String, Entry>>,
    queue: Sender<String>,
}

pub fn id_of(object: &ObjectId) -> String {
    hex(&object.as_bytes()[..12])
}

impl Transfers {
    pub fn path_in(core: &Core) -> PathBuf {
        core.dir.join("transfers")
    }

    pub fn start(core: Arc<Core>, out: Output) -> Outcome<Arc<Self>> {
        let dir = Self::path_in(&core);
        private_dir(&dir)?;
        let mut table = BTreeMap::new();
        for file in fs::read_dir(&dir)? {
            let path = file?.path();
            if path.extension().is_none_or(|ext| ext != "json") {
                continue;
            }
            // A damaged record only loses resumable progress of that transfer.
            let Ok(Some(mut record)) = load::<Transfer>(&path) else {
                eprintln!("quantlinks-sidecar: ignoring a damaged transfer record");
                continue;
            };
            if matches!(record.state, State::Queued | State::Running) {
                record.state = State::Paused;
            }
            table.insert(
                record.id.clone(),
                Entry {
                    record,
                    cancel: Arc::default(),
                },
            );
        }
        let (queue, inbox) = channel();
        let transfers = Arc::new(Self {
            dir,
            core,
            out,
            table: Mutex::new(table),
            queue,
        });
        let worker = Arc::clone(&transfers);
        thread::spawn(move || worker.work(inbox));
        Ok(transfers)
    }

    fn file(&self, id: &str, ext: &str) -> PathBuf {
        self.dir.join(format!("{id}.{ext}"))
    }

    fn publish(&self, record: &Transfer) {
        self.out.event("transfer", record);
    }

    pub fn list(&self) -> Vec<Transfer> {
        lock(&self.table)
            .values()
            .map(|entry| entry.record.clone())
            .collect()
    }

    fn admit(&self, record: Transfer) -> Outcome<Transfer> {
        let mut table = lock(&self.table);
        if let Some(held) = table.get(&record.id) {
            if matches!(held.record.state, State::Queued | State::Running) {
                return Err(Failure::new("conflict", "this transfer is already running"));
            }
        } else if table.len() >= MAX_TRANSFERS {
            let finished: Vec<String> = table
                .values()
                .filter(|entry| entry.record.state == State::Done)
                .map(|entry| entry.record.id.clone())
                .collect();
            for id in &finished {
                self.erase(id)?;
                table.remove(id);
            }
            if finished.is_empty() {
                return Err(Failure::new("conflict", "too many unfinished transfers"));
            }
        }
        save(&self.file(&record.id, "json"), &record)?;
        table.insert(
            record.id.clone(),
            Entry {
                record: record.clone(),
                cancel: Arc::default(),
            },
        );
        drop(table);
        self.enqueue(record)
    }

    fn enqueue(&self, record: Transfer) -> Outcome<Transfer> {
        self.publish(&record);
        self.queue
            .send(record.id.clone())
            .map_err(|_| Failure::new("internal", "transfer worker stopped"))?;
        Ok(record)
    }

    pub fn download(
        &self,
        object_id: ObjectId,
        mailbox: String,
        mode: ContentMode,
        total: u64,
        metadata: Option<ObjectMetadata>,
        destination: PathBuf,
    ) -> Outcome<Transfer> {
        if !destination.is_absolute() {
            return Err(Failure::invalid("destination must be absolute"));
        }
        self.admit(Transfer {
            id: id_of(&object_id),
            direction: Direction::Download,
            state: State::Queued,
            object_id,
            mailbox,
            mode,
            media_type: metadata.as_ref().map(|meta| meta.media_type.clone()),
            filename: metadata.map(|meta| meta.filename),
            done: 0,
            total,
            resumed_from: 0,
            destination: Some(destination),
            node: None,
            directory_version: None,
            error: None,
        })
    }

    pub fn upload(
        &self,
        object: &ObjectDocument,
        metadata: ObjectMetadata,
        node: Option<String>,
        directory_version: Option<u64>,
    ) -> Outcome<Transfer> {
        let id = id_of(&object.id);
        let bytes = object.encode()?;
        write_private(&self.file(&id, "part"), &bytes)?;
        self.admit(Transfer {
            id,
            direction: Direction::Upload,
            state: State::Queued,
            object_id: object.id.clone(),
            mailbox: object.body.recipient.mailbox.clone(),
            mode: object.body.recipient.mode,
            filename: Some(metadata.filename),
            media_type: Some(metadata.media_type),
            done: 0,
            total: bytes.len() as u64,
            resumed_from: 0,
            destination: None,
            node,
            directory_version,
            error: None,
        })
    }

    pub fn cancel(&self, id: &str) -> Outcome<()> {
        let mut table = lock(&self.table);
        let entry = table.get_mut(id).ok_or_else(missing)?;
        entry.cancel.store(true, Ordering::SeqCst);
        if entry.record.state == State::Queued {
            entry.record.state = State::Paused;
            save(&self.file(id, "json"), &entry.record)?;
            let record = entry.record.clone();
            drop(table);
            self.publish(&record);
        }
        Ok(())
    }

    pub fn resume(&self, id: &str) -> Outcome<Transfer> {
        let mut table = lock(&self.table);
        let entry = table.get_mut(id).ok_or_else(missing)?;
        if !matches!(entry.record.state, State::Paused | State::Failed) {
            return Err(Failure::new("conflict", "this transfer cannot be resumed"));
        }
        let mut record = entry.record.clone();
        record.state = State::Queued;
        record.error = None;
        save(&self.file(id, "json"), &record)?;
        entry.record = record.clone();
        entry.cancel = Arc::default();
        drop(table);
        self.enqueue(record)
    }

    fn erase(&self, id: &str) -> Outcome<()> {
        remove_optional(&self.file(id, "json"))?;
        remove_optional(&self.file(id, "part"))
    }

    pub fn discard(&self, id: &str) -> Outcome<()> {
        let mut table = lock(&self.table);
        let entry = table.get(id).ok_or_else(missing)?;
        if matches!(entry.record.state, State::Queued | State::Running) {
            return Err(Failure::new("conflict", "stop this transfer first"));
        }
        self.erase(id)?;
        table.remove(id);
        Ok(())
    }

    /// Records progress in memory and tells the host at a bounded rate.
    fn progress(&self, id: &str, seen: DownloadProgress, announce: bool, resumed: Option<u64>) {
        let record = {
            let mut table = lock(&self.table);
            let Some(entry) = table.get_mut(id) else {
                return;
            };
            entry.record.done = seen.done;
            entry.record.total = seen.total;
            if let Some(resumed) = resumed {
                entry.record.resumed_from = resumed;
            }
            entry.record.clone()
        };
        if announce {
            self.publish(&record);
        }
    }

    fn settle(&self, id: &str, change: impl FnOnce(&mut Transfer)) -> Option<Transfer> {
        let record = {
            let mut table = lock(&self.table);
            let entry = table.get_mut(id)?;
            change(&mut entry.record);
            entry.record.clone()
        };
        if let Err(error) = save(&self.file(id, "json"), &record) {
            eprintln!(
                "quantlinks-sidecar: cannot save progress: {}",
                error.message
            );
        }
        self.publish(&record);
        Some(record)
    }

    fn work(&self, inbox: Receiver<String>) {
        let mut link = Link::default();
        while let Ok(id) = inbox.recv() {
            let claimed = {
                let mut table = lock(&self.table);
                table.get_mut(&id).and_then(|entry| {
                    (entry.record.state == State::Queued).then(|| {
                        entry.record.state = State::Running;
                        (entry.record.clone(), Arc::clone(&entry.cancel))
                    })
                })
            };
            let Some((record, cancel)) = claimed else {
                continue;
            };
            self.publish(&record);
            let part = self.file(&id, "part");
            let mut last: Option<Instant> = None;
            let continues = part.exists();
            let direction = record.direction;
            // Uploads first report after sending a chunk, so their resume point
            // is what the previous attempt reached.
            let sent = record.done;
            let mut report = |seen: DownloadProgress| {
                let first = last.is_none();
                let announce = last.is_none_or(|at| at.elapsed() >= PROGRESS_EVERY);
                if announce {
                    last = Some(Instant::now());
                }
                self.progress(
                    &id,
                    seen,
                    announce,
                    first.then_some(match direction {
                        Direction::Upload => sent,
                        Direction::Download if continues => seen.done,
                        Direction::Download => 0,
                    }),
                );
                !cancel.load(Ordering::SeqCst)
            };
            let result = match record.direction {
                Direction::Download => self.fetch(&mut link, &record, &part, &mut report).map(Some),
                Direction::Upload => self
                    .push(&mut link, &record, &part, &mut report)
                    .map(|()| None),
            };
            if result.is_ok() {
                // The outcome is already durable at its destination.
                drop(remove_optional(&part));
            }
            if result.as_ref().is_err_and(|error| error.code == "revoked") {
                link.close();
            }
            self.settle(&id, |held| match result {
                Ok(metadata) => {
                    held.state = State::Done;
                    held.done = held.total;
                    if let Some(metadata) = metadata {
                        held.filename = Some(crate::control::safe_name(&metadata.filename));
                        held.media_type = Some(metadata.media_type);
                    }
                }
                Err(error) if error.code == "cancelled" => held.state = State::Paused,
                Err(error) => {
                    held.state = if error.code == "offline" {
                        State::Paused
                    } else {
                        State::Failed
                    };
                    held.error = Some(error.code);
                }
            });
        }
    }

    fn fetch(
        &self,
        link: &mut Link,
        record: &Transfer,
        part: &Path,
        report: &mut dyn FnMut(DownloadProgress) -> bool,
    ) -> Outcome<ObjectMetadata> {
        let stored = self.core.grant()?;
        let destination = record
            .destination
            .as_deref()
            .ok_or_else(|| Failure::invalid("download has no destination"))?;
        let bytes = link.retry(&self.core, |client| {
            client.download_resumable(&record.object_id, &record.mailbox, part, &mut *report)
        })?;
        let saved = verify_and_save_object_with_service(
            &bytes,
            Some(&self.core.device),
            Some(stored.server()),
            now(),
            destination,
        )?;
        saved
            .opened
            .map(|opened| opened.metadata)
            .ok_or_else(|| Failure::new("authentication", "object was not opened"))
    }

    fn push(
        &self,
        link: &mut Link,
        record: &Transfer,
        part: &Path,
        report: &mut dyn FnMut(DownloadProgress) -> bool,
    ) -> Outcome<()> {
        let object = ObjectDocument::decode(&fs::read(part)?)?;
        link.retry(&self.core, |client| {
            client.upload(&object, record.node.as_deref(), &mut *report)
        })?;
        Ok(())
    }
}

fn missing() -> Failure {
    Failure::invalid("unknown transfer")
}
