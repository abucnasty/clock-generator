//! Physical simulator state and cumulative output at the start-phase proof's bin boundaries.
use crate::config::Labels;
use crate::world::World;
pub(crate) use crate::contracts::options::phase_crossings::Request;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::fmt::Write;

pub fn record(mut world: World, labels: &Labels, request: &Request) -> Result<Value, String> {
    if world.tick != 0 || request.offset < 0 || request.bin_ticks <= 0 || request.max_crossings > 48 || request.circuit_latency < 0 {
        return Err("start phase proof: invalid crossing range or start".into());
    }
    let indices = |ids: &[String]| ids.iter().map(|id|
        labels.inserters.iter().position(|(name, _)| name == id).ok_or_else(|| format!("start phase proof: no inserter {id}"))
    ).collect::<Result<Vec<_>, String>>();
    let outputs = indices(&request.output_ids)?;
    let exports = request.exports.iter().map(|export| {
        let item = world.items.iter().position(|item| *item == export.item).ok_or("start phase proof: an exported item is not in the build")?;
        Ok((indices(&export.filler_ids)?, item))
    }).collect::<Result<Vec<_>, String>>()?;
    let mut rows = vec![];
    let mut own = HashSet::new();
    let mut until = request.offset;
    for _ in 0..=request.max_crossings {
        while world.tick < until { crate::step(&mut world)?; }
        let words = crate::keys::observed_words(&mut world, false)?;
        let mut key = format!("{}:", (request.circuit_latency - world.tick).max(0));
        for word in &words { write!(key, "{word:x},").expect("write to String"); }
        let dropped = outputs.iter().map(|&id| world.inserters[id].output_dropped()).sum::<f64>();
        let exported = exports.iter().map(|(ids, item)| ids.iter().map(|&id| world.inserters[id].dropped_of(*item)).sum::<f64>()).collect::<Vec<_>>();
        let done = request.known.contains(&key) || !own.insert(key.clone());
        rows.push(json!({"key":key,"tick":world.tick,"dropped":dropped,"exports":exported}));
        if done { break; }
        until = until.checked_add(request.bin_ticks).ok_or("start phase proof: bin exceeds the tick range")?;
    }
    Ok(Value::Array(rows))
}
