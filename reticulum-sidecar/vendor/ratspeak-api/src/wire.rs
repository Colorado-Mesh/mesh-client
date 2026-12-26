//! The wire contract: each command's arguments as the host reads them, and
//! each reply and event payload as the host sends them, as JSON Schema keyed
//! by wire name. `api/wire-contract.json` keeps a snapshot, and
//! `tools/check-wire-contract.py` tells whether a change needs a new
//! `API_VERSION`.

use std::collections::BTreeMap;

use schemars::SchemaGenerator;
use schemars::generate::{Contract, SchemaSettings};
use serde_json::{Map, Value, json};

use crate::{API_VERSION, BinaryCommand, Command, CommandVisitor, Event, events};

/// Where the arguments' and the outputs' shared definitions live.
const INPUTS: &str = "/inputs";
const OUTPUTS: &str = "/outputs";

struct Snapshot {
    inputs: SchemaGenerator,
    outputs: SchemaGenerator,
    commands: BTreeMap<&'static str, Value>,
    events: BTreeMap<&'static str, Value>,
}

fn generator(contract: Contract, definitions: &'static str) -> SchemaGenerator {
    SchemaSettings::draft2020_12()
        .with(|settings| {
            settings.contract = contract;
            settings.definitions_path = definitions.into();
        })
        .into_generator()
}

impl CommandVisitor for Snapshot {
    fn command<C: Command>(&mut self) {
        let args = self.inputs.subschema_for::<C>();
        let reply = self.outputs.subschema_for::<C::Reply>();
        self.commands
            .insert(C::NAME, json!({ "args": args, "reply": reply }));
    }

    fn binary<C: BinaryCommand>(&mut self) {
        let args = self.inputs.subschema_for::<C>();
        self.commands
            .insert(C::NAME, json!({ "args": args, "reply": "bytes" }));
    }
}

impl events::Visitor for Snapshot {
    fn visit<E: Event>(&mut self) {
        let payload = self.outputs.subschema_for::<E::Payload>();
        self.events.insert(E::NAME, json!(payload));
    }
}

/// The contract this build speaks. Documentation is left out: it is not part
/// of the wire.
pub fn contract() -> Value {
    let mut snapshot = Snapshot {
        inputs: generator(Contract::Deserialize, INPUTS),
        outputs: generator(Contract::Serialize, OUTPUTS),
        commands: BTreeMap::new(),
        events: BTreeMap::new(),
    };
    crate::visit_commands(&mut snapshot);
    events::visit_all(&mut snapshot);
    let mut contract = json!({
        "api_version": API_VERSION.to_string(),
        "commands": snapshot.commands,
        "events": snapshot.events,
        "inputs": sorted(snapshot.inputs.take_definitions(true)),
        "outputs": sorted(snapshot.outputs.take_definitions(true)),
    });
    strip_documentation(&mut contract);
    contract
}

fn sorted(definitions: Map<String, Value>) -> BTreeMap<String, Value> {
    definitions.into_iter().collect()
}

/// Drops `description` keywords, never a property that happens to share the name.
fn strip_documentation(value: &mut Value) {
    match value {
        Value::Object(map) => {
            map.remove("description");
            for (key, child) in map.iter_mut() {
                if matches!(key.as_str(), "properties" | "$defs" | "patternProperties") {
                    if let Value::Object(named) = child {
                        named.values_mut().for_each(strip_documentation);
                    }
                } else if !matches!(key.as_str(), "default" | "const" | "enum" | "examples") {
                    strip_documentation(child);
                }
            }
        }
        Value::Array(items) => items.iter_mut().for_each(strip_documentation),
        _ => {}
    }
}
