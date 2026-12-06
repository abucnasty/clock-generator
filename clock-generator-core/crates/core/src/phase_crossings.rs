//! Physical simulator state and cumulative output at the start-phase proof's bin boundaries.
use crate::config::Labels;
use crate::world::World;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::fmt::Write;

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    pub offset: i64,
    pub bin_ticks: i64,
    pub max_crossings: usize,
    pub circuit_latency: i64,
    pub output_ids: Vec<String>,
    pub exports: Vec<Vec<String>>,
    pub known: HashSet<String>,
}

pub fn record(mut world: World, labels: &Labels, request: &Request) -> Result<Value, String> {
    if world.tick != 0 || request.offset < 0 || request.bin_ticks <= 0 || request.max_crossings > 48 || request.circuit_latency < 0 {
        return Err("start phase proof: invalid crossing range or start".into());
    }
    let indices = |ids: &[String]| ids.iter().map(|id|
        labels.inserters.iter().position(|(name, _)| name == id).ok_or_else(|| format!("start phase proof: no inserter {id}"))
    ).collect::<Result<Vec<_>, String>>();
    let outputs = indices(&request.output_ids)?;
    let exports = request.exports.iter().map(|ids| indices(ids)).collect::<Result<Vec<_>, _>>()?;
    let mut rows = vec![];
    let mut own = HashSet::new();
    let mut words = vec![];
    let mut until = request.offset;
    for _ in 0..=request.max_crossings {
        while world.tick < until { crate::step(&mut world); }
        crate::keys::physical_key(&mut world, &mut words)?;
        let mut key = format!("{}:", (request.circuit_latency - world.tick).max(0));
        for word in &words { write!(key, "{word:x},").expect("write to String"); }
        let sum = |ids: &[usize]| ids.iter().map(|&id| world.inserters[id].items_dropped).sum::<f64>();
        let done = request.known.contains(&key) || !own.insert(key.clone());
        rows.push(json!({"key":key,"tick":world.tick,"dropped":sum(&outputs),"exports":exports.iter().map(|ids| sum(ids)).collect::<Vec<_>>()}));
        if done { break; }
        until = until.checked_add(request.bin_ticks).ok_or("start phase proof: bin exceeds the tick range")?;
    }
    Ok(Value::Array(rows))
}
