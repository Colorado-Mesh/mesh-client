//! Stretching a passcode in the app it was typed in, for a host without the
//! memory: iOS ends the packet tunnel at 50 MiB, and a busy network leaves
//! less than a stretch takes.
//!
//! The host refuses the call with what it needs stretched ([`Ask`]); the app
//! does that and calls again with the [`Answer`]s. The host still judges the
//! passcode, counts the tries and holds the waits: an answer is worth what
//! typing the passcode is, and one that is wrong opens nothing.

use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use ratspeak_api::Secret;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use zeroize::Zeroizing;

use crate::stretch::Stretch;
use crate::{PRK_LEN, VaultError, VaultParams, validate_passcode};

/// Where a call's payload carries its answers.
pub const ANSWERS: &str = "stretched";
/// Calls an app makes for one the user made, at most.
pub const MAX_CALLS: usize = 5;
const SALT_LEN: usize = 16;
/// What the commands call a passcode or PIN.
const FIELDS: [&str; 6] = [
    "current",
    "current_pin",
    "identity_passcode",
    "passcode",
    "pin",
    "secret",
];

/// One passcode of a call to stretch, by where it is in the payload.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Ask {
    at: String,
    trimmed: bool,
    salt: String,
    m_cost: u32,
    t_cost: u32,
    p_cost: u32,
}

#[derive(Serialize, Deserialize)]
pub struct Answer {
    #[serde(flatten)]
    ask: Ask,
    key: Secret,
}

/// Whether `payload` carries something a host may ask to have stretched.
pub fn carries_passcode(payload: &Value) -> bool {
    !passcodes(payload).is_empty()
}

/// The app's part: what the host asked of `payload`, one after another.
pub fn answer(payload: &Value, asks: &[Ask]) -> Result<Vec<Answer>, VaultError> {
    asks.iter()
        .map(|ask| {
            let typed = payload
                .pointer(&ask.at)
                .and_then(Value::as_str)
                .ok_or_else(|| VaultError::InvalidFormat("no passcode there".into()))?;
            let typed = if ask.trimmed { typed.trim() } else { typed };
            validate_passcode(typed)?;
            let salt = salt_bytes(&ask.salt)?;
            let params = VaultParams {
                m_cost: ask.m_cost,
                t_cost: ask.t_cost,
                p_cost: ask.p_cost,
            };
            let key = Stretch::here(params.checked()?)?.run(typed, &salt)?;
            Ok(Answer {
                ask: ask.clone(),
                key: Secret::new(hex::encode(*key)),
            })
        })
        .collect()
}

struct Typed {
    at: String,
    passcode: Zeroizing<String>,
}

struct Call {
    typed: Vec<Typed>,
    answers: Vec<Answer>,
    asks: Mutex<Vec<Ask>>,
}

static CALLS: Mutex<Vec<Arc<Call>>> = Mutex::new(Vec::new());

fn calls() -> MutexGuard<'static, Vec<Arc<Call>>> {
    CALLS.lock().unwrap_or_else(PoisonError::into_inner)
}

/// While this lives, a passcode of the call is stretched by its app alone.
pub struct Assisted(Arc<Call>);

/// The host's part, around a call from an app that answers. Takes the answers
/// out of `payload`; `None` when it carries no passcode.
pub fn assisted(payload: &mut Value) -> Option<Assisted> {
    let answers = payload
        .as_object_mut()
        .and_then(|fields| fields.remove(ANSWERS))
        .and_then(|answers| serde_json::from_value(answers).ok())
        .unwrap_or_default();
    let typed = passcodes(payload);
    if typed.is_empty() {
        return None;
    }
    let call = Arc::new(Call {
        typed,
        answers,
        asks: Mutex::default(),
    });
    calls().push(Arc::clone(&call));
    Some(Assisted(call))
}

impl Assisted {
    /// What the call could not go on without.
    pub fn asks(&self) -> Vec<Ask> {
        self.0
            .asks
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }
}

impl Drop for Assisted {
    fn drop(&mut self) {
        calls().retain(|call| !Arc::ptr_eq(call, &self.0));
    }
}

/// `passcode`, stretched by the app whose call carries it: `None` when no such
/// call is running, and [`VaultError::NoRoom`] once it is asked for.
pub(crate) fn stretched(
    passcode: &str,
    salt: &[u8],
    params: VaultParams,
) -> Result<Option<Zeroizing<[u8; PRK_LEN]>>, VaultError> {
    let salt = hex::encode(salt);
    let Some((call, at, trimmed)) = carrying(passcode) else {
        return Ok(None);
    };
    let ask = Ask {
        at,
        trimmed,
        salt,
        m_cost: params.m_cost,
        t_cost: params.t_cost,
        p_cost: params.p_cost,
    };
    if let Some(answer) = call.answers.iter().find(|answer| answer.ask == ask) {
        let mut key = Zeroizing::new([0; PRK_LEN]);
        hex::decode_to_slice(answer.key.expose(), key.as_mut())
            .map_err(|_| VaultError::InvalidFormat("a stretched passcode".into()))?;
        return Ok(Some(key));
    }
    let mut asks = call.asks.lock().unwrap_or_else(PoisonError::into_inner);
    if !asks.contains(&ask) {
        asks.push(ask);
    }
    Err(VaultError::NoRoom)
}

/// A salt to seal under `passcode` with: the one its app has stretched it
/// with already, or a new one.
pub(crate) fn salt(passcode: &str, params: VaultParams) -> [u8; SALT_LEN] {
    carrying(passcode)
        .and_then(|(call, at, _)| {
            let answer = call.answers.iter().find(|answer| {
                let ask = &answer.ask;
                ask.at == at
                    && (ask.m_cost, ask.t_cost, ask.p_cost)
                        == (params.m_cost, params.t_cost, params.p_cost)
            })?;
            salt_bytes(&answer.ask.salt).ok()
        })
        .unwrap_or_else(rns_crypto::random::random_16)
}

fn carrying(passcode: &str) -> Option<(Arc<Call>, String, bool)> {
    calls().iter().find_map(|call| {
        let found = |trimmed: bool| {
            call.typed.iter().find(|typed| {
                let typed = typed.passcode.as_str();
                passcode == if trimmed { typed.trim() } else { typed }
            })
        };
        let (typed, trimmed) = match found(false) {
            Some(typed) => (typed, false),
            None => (found(true)?, true),
        };
        Some((Arc::clone(call), typed.at.clone(), trimmed))
    })
}

fn salt_bytes(salt: &str) -> Result<[u8; SALT_LEN], VaultError> {
    let mut bytes = [0; SALT_LEN];
    hex::decode_to_slice(salt, &mut bytes)
        .map_err(|_| VaultError::InvalidFormat("a passcode's salt".into()))?;
    Ok(bytes)
}

/// Passcodes sit at the top of a payload or in its `args`.
fn passcodes(payload: &Value) -> Vec<Typed> {
    [("", payload), ("/args", &payload["args"])]
        .into_iter()
        .flat_map(|(under, fields)| {
            FIELDS.iter().filter_map(move |field| {
                let passcode = fields.get(field)?.as_str()?;
                (!passcode.is_empty()).then(|| Typed {
                    at: format!("{under}/{field}"),
                    passcode: Zeroizing::new(passcode.into()),
                })
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    const COST: VaultParams = VaultParams {
        m_cost: 64,
        t_cost: 1,
        p_cost: 1,
    };

    #[test]
    fn an_apps_answer_is_what_the_host_would_have_derived() {
        let typed = json!({ "args": { "passcode": " assisted-one ", "hash": "ab" } });
        let salt = [4; SALT_LEN];
        let mut first = typed.clone();
        let call = assisted(&mut first).unwrap();
        for passcode in [" assisted-one ", "assisted-one"] {
            assert!(matches!(
                stretched(passcode, &salt, COST),
                Err(VaultError::NoRoom)
            ));
        }
        // Another passcode is this process's own work.
        assert!(stretched("assisted-other", &salt, COST).unwrap().is_none());
        let asks = call.asks();
        assert_eq!(asks.len(), 2);
        drop(call);
        assert!(stretched("assisted-one", &salt, COST).unwrap().is_none());

        let mut again = typed.clone();
        again[ANSWERS] = serde_json::to_value(answer(&typed, &asks).unwrap()).unwrap();
        let call = assisted(&mut again).unwrap();
        assert_eq!(again, typed, "a command never sees the answers");
        for passcode in [" assisted-one ", "assisted-one"] {
            let ours = Stretch::here(COST.checked().unwrap())
                .unwrap()
                .run(passcode, &salt)
                .unwrap();
            assert_eq!(stretched(passcode, &salt, COST).unwrap(), Some(ours));
        }
        assert!(call.asks().is_empty());
        // What is sealed next takes the salt already stretched with.
        assert_eq!(super::salt(" assisted-one ", COST), salt);
    }

    #[test]
    fn a_call_without_a_passcode_is_left_alone() {
        assert!(!carries_passcode(&json!({ "args": { "text": "hello" } })));
        assert!(!carries_passcode(&Value::Null));
        assert!(assisted(&mut json!({ "passcode": null })).is_none());
    }

    #[test]
    fn an_ask_past_what_a_vault_may_cost_is_refused() {
        let ask = Ask {
            at: "/passcode".into(),
            trimmed: false,
            salt: "00".repeat(SALT_LEN),
            m_cost: u32::MAX,
            t_cost: 1,
            p_cost: 1,
        };
        assert!(answer(&json!({ "passcode": "x" }), &[ask]).is_err());
    }
}
