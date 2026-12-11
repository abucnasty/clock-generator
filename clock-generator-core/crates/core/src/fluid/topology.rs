use super::{Boundary, Issue, Pool, Volume};
use crate::fraction::Fraction;
use serde::Deserialize;
use serde_json::Value;
use std::collections::HashSet;

#[derive(Deserialize)]
struct Topology {
    systems: Vec<System>,
    segments: Vec<Segment>,
    machines: Vec<Machine>,
    connections: Vec<Connection>,
    pumps: Vec<Pump>,
    boundaries: Vec<ImportedBoundary>,
}

#[derive(Deserialize)]
struct System {
    id: String,
    fluid: Option<String>,
    segments: Vec<String>,
}

#[derive(Deserialize)]
struct Machine {
    boxes: Vec<LocalBox>,
}

#[derive(Deserialize)]
struct LocalBox {
    id: String,
    system: String,
    fluid: String,
    capacity: Capacity,
}

#[derive(Deserialize)]
struct Segment {
    id: String,
    system: String,
    fluid: Option<String>,
    capacity: Capacity,
}

#[derive(Deserialize)]
struct Pump {
    system: Option<String>,
    from: Option<String>,
    to: Option<String>,
}

#[derive(Deserialize)]
struct Connection {
    segment: String,
    #[serde(default)]
    terrain_unverified: bool,
}

#[derive(Deserialize)]
struct ImportedBoundary {
    entity_number: i64,
    segment: String,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum Capacity {
    Known { volume: f64 },
    Unresolved,
}

impl Capacity {
    fn part(&self, id: String) -> Result<Volume, Issue> {
        let amount = match *self {
            Self::Known { volume } => {
                let amount = Fraction::parse(volume).map_err(|_| Issue::Precision)?;
                amount.nonnegative_exact().ok_or(Issue::Precision)?;
                Some(amount)
            }
            Self::Unresolved => None,
        };
        Ok(Volume { id, amount })
    }
}

/// Read a passive pool's local and segment capacity inputs from saved import metadata.
/// Supply a declaration for each imported boundary in this system, using its
/// decimal entity number as `Boundary::id` and the system ID as `Boundary::pool`.
/// A missing declaration or rate yields `Issue::UnresolvedBoundary`. Pass the same
/// declarations to the candidate to account for their transfers.
/// Effective box volumes can remain unresolved until a matching capacity profile is available.
pub fn passive_pool(
    topology: &Value,
    system: &str,
    opening: Fraction,
    declared_boundaries: &[Boundary],
) -> Result<Pool, Issue> {
    let layout = Topology::deserialize(topology).map_err(|_| Issue::UnsupportedPath)?;
    let system_row = layout
        .systems
        .iter()
        .find(|row| row.id == system)
        .ok_or(Issue::InvalidPort)?;
    let fluid = system_row
        .fluid
        .as_deref()
        .filter(|name| !name.is_empty())
        .ok_or(Issue::InvalidPort)?;
    let segment_ids: HashSet<_> = system_row.segments.iter().map(String::as_str).collect();
    if layout
        .boundaries
        .iter()
        .filter(|boundary| segment_ids.contains(boundary.segment.as_str()))
        .any(|boundary| {
            let id = boundary.entity_number.to_string();
            !declared_boundaries.iter().any(|declared| {
                declared.id == id
                    && declared.pool == system
                    && declared
                        .units_per_tick
                        .and_then(|rate| rate.nonnegative_exact())
                        .is_some()
            })
        })
    {
        return Err(Issue::UnresolvedBoundary);
    }
    if layout.pumps.iter().any(|pump| {
        pump.system.as_deref() == Some(system)
            && matches!((&pump.from, &pump.to), (Some(from), Some(to)) if from != to)
    }) || layout
        .connections
        .iter()
        .any(|edge| edge.terrain_unverified && segment_ids.contains(edge.segment.as_str()))
    {
        return Err(Issue::UnsupportedPath);
    }

    let mut present = HashSet::new();
    let mut segments = Vec::new();
    for segment in &layout.segments {
        let listed = segment_ids.contains(segment.id.as_str());
        if listed != (segment.system == system) {
            return Err(Issue::InvalidPort);
        }
        if listed {
            if segment.fluid.as_deref().is_some_and(|name| name != fluid) {
                return Err(Issue::InvalidPort);
            }
            present.insert(segment.id.as_str());
            segments.push(segment.capacity.part(segment.id.clone())?);
        }
    }
    if present != segment_ids {
        return Err(Issue::InvalidPort);
    }
    let mut boxes = Vec::new();
    for local in layout
        .machines
        .iter()
        .flat_map(|machine| &machine.boxes)
        .filter(|local| local.system == system)
    {
        if local.fluid != fluid {
            return Err(Issue::InvalidPort);
        }
        boxes.push(local.capacity.part(local.id.clone())?);
    }
    Ok(Pool {
        id: system.into(),
        fluid: fluid.into(),
        opening,
        boxes,
        segments,
    })
}
