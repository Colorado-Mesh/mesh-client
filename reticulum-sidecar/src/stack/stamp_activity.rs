//! Stamp work activity forwarding (rsReticulum 1.6 / rsLXMF 1.6 stamp events).

use std::collections::VecDeque;
use std::sync::{LazyLock, Mutex, PoisonError};
use std::time::Duration;

use rns_runtime::reticulum::ReticulumHandle;
use rns_runtime::stamp_events::StampEvent;
use serde_json::{Value, json};
use tokio::sync::broadcast;

use super::live_tasks::LiveTasks;

const MAX_RECENT: usize = 50;

static RECENT: LazyLock<Mutex<VecDeque<Value>>> = LazyLock::new(|| Mutex::new(VecDeque::new()));

pub fn clear() {
    RECENT
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .clear();
}

pub fn snapshot() -> Vec<Value> {
    RECENT
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .iter()
        .cloned()
        .collect()
}

fn record(value: Value) {
    let mut recent = RECENT.lock().unwrap_or_else(PoisonError::into_inner);
    if recent.len() >= MAX_RECENT {
        recent.pop_front();
    }
    recent.push_back(value);
}

fn hex16(hash: &[u8; 16]) -> String {
    hex::encode(hash)
}

fn elapsed_ms(elapsed: Duration) -> f64 {
    elapsed.as_secs_f64() * 1000.0
}

/// Convert one rsReticulum stamp event to the sidecar WS/diagnostics JSON shape.
pub fn reticulum_stamp_json(event: &StampEvent) -> Value {
    match event {
        StampEvent::DestinationStampStarted {
            destination_hash,
            target,
        } => json!({
            "source": "reticulum",
            "category": "destination",
            "phase": "started",
            "destination_hash": hex16(destination_hash),
            "target": target,
        }),
        StampEvent::DestinationStampFinished {
            destination_hash,
            value,
            elapsed,
        } => json!({
            "source": "reticulum",
            "category": "destination",
            "phase": "finished",
            "destination_hash": hex16(destination_hash),
            "value": value,
            "elapsed_ms": elapsed_ms(*elapsed),
        }),
        StampEvent::DestinationStampCancelled {
            destination_hash,
            elapsed,
        } => json!({
            "source": "reticulum",
            "category": "destination",
            "phase": "cancelled",
            "destination_hash": hex16(destination_hash),
            "elapsed_ms": elapsed_ms(*elapsed),
        }),
        StampEvent::DestinationStampFailed {
            destination_hash,
            elapsed,
        } => json!({
            "source": "reticulum",
            "category": "destination",
            "phase": "failed",
            "destination_hash": hex16(destination_hash),
            "elapsed_ms": elapsed_ms(*elapsed),
        }),
        StampEvent::AnnounceHeld {
            destination_hash,
            path_response,
        } => json!({
            "source": "reticulum",
            "category": "announce",
            "phase": "held",
            "destination_hash": hex16(destination_hash),
            "path_response": path_response,
        }),
        StampEvent::AnnounceReleased {
            destination_hash,
            path_response,
        } => json!({
            "source": "reticulum",
            "category": "announce",
            "phase": "released",
            "destination_hash": hex16(destination_hash),
            "path_response": path_response,
        }),
        StampEvent::LinkRequestStampStarted {
            destination_hash,
            cost,
            announced,
        } => json!({
            "source": "reticulum",
            "category": "link_request",
            "phase": "started",
            "destination_hash": hex16(destination_hash),
            "cost": cost,
            "announced": announced,
        }),
        StampEvent::LinkRequestStampFinished {
            destination_hash,
            cost,
            elapsed,
        } => json!({
            "source": "reticulum",
            "category": "link_request",
            "phase": "finished",
            "destination_hash": hex16(destination_hash),
            "cost": cost,
            "elapsed_ms": elapsed_ms(*elapsed),
        }),
        StampEvent::LinkRequestStampCancelled {
            destination_hash,
            cost,
            elapsed,
        } => json!({
            "source": "reticulum",
            "category": "link_request",
            "phase": "cancelled",
            "destination_hash": hex16(destination_hash),
            "cost": cost,
            "elapsed_ms": elapsed_ms(*elapsed),
        }),
        StampEvent::LinkRequestStampTimedOut {
            destination_hash,
            cost,
            elapsed,
        } => json!({
            "source": "reticulum",
            "category": "link_request",
            "phase": "timed_out",
            "destination_hash": hex16(destination_hash),
            "cost": cost,
            "elapsed_ms": elapsed_ms(*elapsed),
        }),
        StampEvent::LinkRequestStampFailed {
            destination_hash,
            cost,
            elapsed,
        } => json!({
            "source": "reticulum",
            "category": "link_request",
            "phase": "failed",
            "destination_hash": hex16(destination_hash),
            "cost": cost,
            "elapsed_ms": elapsed_ms(*elapsed),
        }),
        StampEvent::PathRequestStampGenerated {
            destination_hash,
            value,
            elapsed,
        } => json!({
            "source": "reticulum",
            "category": "path_request",
            "phase": "generated",
            "destination_hash": hex16(destination_hash),
            "value": value,
            "elapsed_ms": elapsed_ms(*elapsed),
        }),
        StampEvent::PathRequestStampTimedOut {
            destination_hash,
            elapsed,
        } => json!({
            "source": "reticulum",
            "category": "path_request",
            "phase": "timed_out",
            "destination_hash": hex16(destination_hash),
            "elapsed_ms": elapsed_ms(*elapsed),
        }),
        _ => json!({ "source": "reticulum", "category": "unknown", "phase": "unknown" }),
    }
}

fn lxmf_work_json(work: lxmf_core::stamp_events::StampWork) -> Value {
    match work {
        lxmf_core::stamp_events::StampWork::Message { message_id } => json!({
            "kind": "message",
            "id": hex::encode(message_id),
        }),
        lxmf_core::stamp_events::StampWork::Propagation { transient_id } => json!({
            "kind": "propagation",
            "id": hex::encode(transient_id),
        }),
        lxmf_core::stamp_events::StampWork::Peering { peer } => json!({
            "kind": "peering",
            "id": hex16(&peer),
        }),
        _ => json!({ "kind": "unknown" }),
    }
}

/// Convert one rsLXMF stamp event to the sidecar WS/diagnostics JSON shape.
pub fn lxmf_stamp_json(event: &lxmf_core::stamp_events::LxmfStampEvent) -> Option<Value> {
    use lxmf_core::stamp_events::LxmfStampEvent;
    let base = |phase: &str, work: lxmf_core::stamp_events::StampWork, cost: f64| {
        json!({
            "source": "lxmf",
            "category": "lxmf",
            "phase": phase,
            "work": lxmf_work_json(work),
            "cost": cost,
        })
    };
    match *event {
        LxmfStampEvent::Started { work, cost } => Some(base("started", work, cost)),
        LxmfStampEvent::Finished {
            work,
            cost,
            value,
            elapsed,
        } => {
            let mut out = base("finished", work, cost);
            out["stamp_value"] = json!(value);
            out["elapsed_ms"] = json!(elapsed_ms(elapsed));
            Some(out)
        }
        LxmfStampEvent::Cancelled {
            work,
            cost,
            elapsed,
        } => {
            let mut out = base("cancelled", work, cost);
            out["elapsed_ms"] = json!(elapsed_ms(elapsed));
            Some(out)
        }
        LxmfStampEvent::TimedOut {
            work,
            cost,
            elapsed,
        } => {
            let mut out = base("timed_out", work, cost);
            out["elapsed_ms"] = json!(elapsed_ms(elapsed));
            Some(out)
        }
        LxmfStampEvent::Failed {
            work,
            cost,
            elapsed,
        } => {
            let mut out = base("failed", work, cost);
            out["elapsed_ms"] = json!(elapsed_ms(elapsed));
            Some(out)
        }
        _ => None,
    }
}

pub fn spawn_forwarders(
    tasks: &LiveTasks,
    handle: &ReticulumHandle,
    event_tx: &broadcast::Sender<String>,
) {
    let mut stamp_rx = handle.subscribe_stamp_events();
    let tx = event_tx.clone();
    tasks.spawn(async move {
        loop {
            match stamp_rx.recv().await {
                Ok(event) => {
                    let payload = reticulum_stamp_json(&event);
                    record(payload.clone());
                    let _ = tx
                        .send(json!({ "type": "stamp.activity", "payload": payload }).to_string());
                }
                Err(broadcast::error::RecvError::Lagged(skipped)) => {
                    tracing::debug!(skipped, "reticulum stamp event subscriber lagged");
                }
                Err(broadcast::error::RecvError::Closed) => break,
            }
        }
    });

    let mut lxmf_rx = lxmf_core::stamp_events::subscribe();
    let tx = event_tx.clone();
    tasks.spawn(async move {
        loop {
            match lxmf_rx.recv().await {
                Ok(event) => {
                    if let Some(payload) = lxmf_stamp_json(&event) {
                        record(payload.clone());
                        let _ = tx.send(
                            json!({ "type": "stamp.activity", "payload": payload }).to_string(),
                        );
                    }
                }
                Err(broadcast::error::RecvError::Lagged(skipped)) => {
                    tracing::debug!(skipped, "lxmf stamp event subscriber lagged");
                }
                Err(broadcast::error::RecvError::Closed) => break,
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reticulum_event_serializes_category_phase_and_hash() {
        let value = reticulum_stamp_json(&StampEvent::PathRequestStampTimedOut {
            destination_hash: [0xAB; 16],
            elapsed: Duration::from_millis(2500),
        });
        assert_eq!(value["source"], "reticulum");
        assert_eq!(value["category"], "path_request");
        assert_eq!(value["phase"], "timed_out");
        assert_eq!(value["destination_hash"], "ab".repeat(16));
        assert_eq!(value["elapsed_ms"], 2500.0);
    }

    #[test]
    fn lxmf_event_serializes_work_id_and_phase() {
        let value = lxmf_stamp_json(&lxmf_core::stamp_events::LxmfStampEvent::Started {
            work: lxmf_core::stamp_events::StampWork::Propagation {
                transient_id: [0xCD; 32],
            },
            cost: 22.5,
        })
        .expect("lxmf event");
        assert_eq!(value["source"], "lxmf");
        assert_eq!(value["phase"], "started");
        assert_eq!(value["work"]["kind"], "propagation");
        assert_eq!(value["work"]["id"], "cd".repeat(32));
        assert_eq!(value["cost"], 22.5);
    }
}
