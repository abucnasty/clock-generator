use crate::contracts::config::MachineConfig;
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashSet;

use super::Issue;

const VERSION: &str = "2.1.24";
const BUILD: u64 = 87808;

#[derive(Deserialize)]
struct Layout {
    prototype_version: String,
    prototype_build: u64,
    blueprint_version: Option<String>,
    machines: Vec<Machine>,
    segments: Vec<Segment>,
    connections: Vec<Connection>,
}

#[derive(Deserialize)]
struct Machine {
    entity_number: i64,
    machine_id: u64,
    prototype: String,
    quality: String,
    recipe_quality: String,
    crafting_speed: f64,
    productivity: f64,
    position: Value,
    direction: u8,
    mirror: bool,
    boxes: Vec<LocalBox>,
}

#[derive(Deserialize)]
struct LocalBox {
    index: u64,
    role: String,
    fluid: String,
    amount: f64,
    multiplier: f64,
    prototype_volumes: Vec<f64>,
    live_ports: usize,
    ports: Vec<Port>,
}

#[derive(Deserialize)]
struct Port {
    id: String,
    position: Value,
    direction: u8,
    flow: String,
    kind: String,
}

#[derive(Deserialize)]
struct Connection {
    a: String,
    b: String,
}

#[derive(Deserialize)]
struct Segment {
    storage: Vec<Storage>,
}

#[derive(Deserialize)]
struct Storage {
    id: String,
    prototype: String,
    quality: String,
}

/// Resolve the local recipe boxes from the two steady-state chain captures,
/// and segment storage from the matching 2.1.24 prototype volumes.
pub(super) fn resolve(
    topology: &Value,
    effective: &[MachineConfig],
    fluid: &str,
) -> Result<Value, Issue> {
    let unknown = Issue::UnresolvedCapacity;
    let layout = Layout::deserialize(topology).map_err(|_| unknown)?;
    if layout.prototype_version != VERSION
        || layout.prototype_build != BUILD
        || layout
            .blueprint_version
            .as_deref()
            .is_some_and(|version| !version.starts_with("2.1.24."))
    {
        return Err(unknown);
    }
    let mut resolved = topology.clone();
    let connected: HashSet<_> = layout
        .connections
        .iter()
        .flat_map(|edge| [edge.a.as_str(), edge.b.as_str()])
        .collect();
    let mut seen = HashSet::new();
    let mut resolved_entities = HashSet::new();
    for (index, machine) in layout.machines.iter().enumerate() {
        if !machine.boxes.iter().any(|local| local.fluid == fluid) {
            continue;
        }
        if !seen.insert(machine.machine_id) {
            return Err(Issue::StaleTopology);
        }
        let config = effective
            .iter()
            .find(|entry| entry.id == machine.machine_id)
            .ok_or(Issue::StaleTopology)?;
        if config
            .prototype
            .as_deref()
            .is_some_and(|prototype| prototype != machine.prototype)
            || config.direction.is_some_and(|direction| direction != machine.direction)
            || config.mirror.is_some_and(|mirror| mirror != machine.mirror)
            || config
                .position
                .as_ref()
                .is_some_and(|position| *position != machine.position)
        {
            return Err(Issue::StaleTopology);
        }
        let role = recipe_role(&config.recipe, fluid).ok_or(unknown)?;
        let (volume, amount, multiplier, port_volume, direction) = if role == "output" {
            (2250, 500.0, 3.0, 100.0, machine.direction)
        } else {
            (220, 20.0, 10.0, 1000.0, machine.direction.wrapping_add(8) % 16)
        };
        if machine.prototype != "foundry"
            || config.prototype.as_deref() != Some("foundry")
            || machine.quality != "normal"
            || machine.recipe_quality != "normal"
            || config.quality.as_deref().unwrap_or("normal") != "normal"
            || config.recipe_quality.unwrap_or_default() != crate::Quality::Normal
            || machine.crafting_speed != 4.0
            || config.crafting_speed != 4.0
            || machine.productivity != 50.0
            || config.productivity != 50.0
            || machine.boxes.len() != 1
            || !matches!(machine.direction, 0 | 4 | 8 | 12)
        {
            return Err(unknown);
        }
        let local = &machine.boxes[0];
        if local.live_ports == 0 {
            return Err(Issue::InvalidPort);
        }
        if local.index != 1
            || local.role != role
            || local.amount != amount
            || local.multiplier != multiplier
            || local.prototype_volumes != [port_volume; 2]
            || local.ports.len() != 2
            || local.live_ports != 1
            || local
                .ports
                .iter()
                .filter(|port| connected.contains(port.id.as_str()))
                .count()
                != 1
            || local.ports.iter().any(|port| {
                port.kind != "surface" || port.flow != role || port.direction != direction
            })
            || !matches_positions(machine, local)
        {
            return Err(unknown);
        }
        let stored = &mut resolved["machines"][index]["boxes"][0]["capacity"];
        validate_volume(stored, volume)?;
        *stored = json!({
            "kind": "known", "volume": volume, "source": "measured", "version": VERSION, "build": BUILD,
            "observation": "LuaEntity.get_fluid_capacity", "ticks": [47397, 47517]
        });
        resolved_entities.insert(machine.entity_number);
    }
    let mut storage_ids = HashSet::new();
    for (index, segment) in layout.segments.iter().enumerate() {
        if topology["segments"][index]["fluid"] != fluid {
            continue;
        }
        let mut total = 0;
        for (storage_index, storage) in segment.storage.iter().enumerate() {
            if !storage_ids.insert(storage.id.as_str()) {
                return Err(Issue::ConflictingVolume);
            }
            let volume = match (storage.prototype.as_str(), storage.quality.as_str()) {
                ("pipe" | "pipe-to-ground", "normal") => 100,
                ("storage-tank", "normal") => 25000,
                _ => return Err(unknown),
            };
            total += volume;
            let stored = &mut resolved["segments"][index]["storage"][storage_index]["capacity"];
            validate_volume(stored, volume)?;
            *stored = json!({"kind": "known", "volume": volume, "source": "prototype"});
        }
        let capacity = &mut resolved["segments"][index]["capacity"];
        validate_volume(capacity, total)?;
        *capacity = json!({"kind": "known", "volume": total, "source": "prototype", "version": VERSION, "build": BUILD});
    }
    if let Some(diagnostics) = resolved["diagnostics"].as_array_mut() {
        diagnostics.retain(|row| {
            row["reason"] != "machine-capacity-unknown"
                || !row["entity_number"]
                    .as_i64()
                    .is_some_and(|id| resolved_entities.contains(&id))
        });
    }
    Ok(resolved)
}

fn matches_positions(machine: &Machine, local: &LocalBox) -> bool {
    let (Some(x), Some(y)) = (
        machine.position["x"].as_f64(),
        machine.position["y"].as_f64(),
    ) else {
        return false;
    };
    let depth = if local.role == "output" { -2.0 } else { 2.0 };
    [-1.0, 1.0].into_iter().all(|side| {
        let (dx, dy) = match machine.direction {
            0 => (side, depth),
            4 => (-depth, side),
            8 => (-side, -depth),
            12 => (depth, -side),
            _ => unreachable!("already checked the cardinal direction"),
        };
        local.ports.iter().any(|port| {
            port.position["x"].as_f64() == Some(x + dx)
                && port.position["y"].as_f64() == Some(y + dy)
        })
    })
}

fn validate_volume(capacity: &Value, volume: u64) -> Result<(), Issue> {
    if capacity["kind"] == "known" && capacity["volume"].as_f64() != Some(volume as f64) {
        return Err(Issue::ConflictingVolume);
    }
    Ok(())
}

pub(super) fn recipe_role(recipe: &str, fluid: &str) -> Option<&'static str> {
    match (recipe, fluid) {
        ("iron-ore-melting", "molten-iron") | ("copper-ore-melting", "molten-copper") => {
            Some("output")
        }
        ("casting-iron", "molten-iron") | ("casting-copper", "molten-copper") => Some("input"),
        _ => None,
    }
}
