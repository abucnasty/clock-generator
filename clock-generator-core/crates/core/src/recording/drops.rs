//! What the lane check's run of one copy alone reads (shared-lane-verdict.ts `runAlone` 791-804, shared-lane-model.ts
//! `recordInserters` 341-352 and `DropRecorder` 302-338; `handSizeFor`, inserter.ts 61): a drop recorder on every
//! inserter of the run's world, put in before the fill and ticked after the inserters' update, and each inserter's hand
//! by item. The reader keeps the ids it names by a filter: `recordInserters`' Map is in the context's order, as this is.
//! Off (None in `World`) for every run that does not ask for it. Reads only: it writes no control, gate, machine or
//! inventory, so the wake list is not told.

use serde_json::{json, Value};

use crate::config::Labels;
use crate::copies_record::{Drops, Hand};
use crate::world::{Item, World};

/// The recorders of a run asked for `drops`: (the inserter's id, its recorder), in the World's inserter order
#[derive(Debug, Clone)]
pub struct DropsRecord {
    every: Vec<(String, Drops)>,
    pub tick_count: u64,
    pub last_tick: i64,
}

impl DropsRecord {
    /// Puts a recorder on every inserter, at tick 0 (`recordInserters` asserts it)
    pub fn of(world: &World, labels: &Labels) -> Result<DropsRecord, String> {
        if world.tick != 0 {
            return Err("The recorders go in before the first tick".into());
        }
        if labels.inserters.len() != world.inserters.len() {
            return Err("the labels name another count of inserters than the World holds".into());
        }
        Ok(DropsRecord { tick_count: 0, last_tick: 0, every: labels.inserters.iter().enumerate().map(|(k, (id, _))| (id.clone(), Drops::of(k, &world.inserters[k]))).collect() })
    }

    /// One tick, after the inserters' update and before the machines
    pub fn tick(&mut self, world: &World) {
        let tick = world.tick;
        self.tick_count += 1;
        self.last_tick = tick;
        for (_, d) in &mut self.every {
            d.tick(&world.inserters[d.inserter], tick);
        }
    }

    /// The member `drops`: per inserter its id, hands, pickups, hand ends, last tick, and its hand for every item of the
    /// World (`hand_size_of`, which is `handSizeFor`: the hand by item, else the configured hand)
    pub fn value(&self, world: &World) -> Value {
        let items = &world.items;
        let name = |i: Option<Item>| i.map_or(String::new(), |i| items[i].clone());
        let hands = |h: &[Hand]| Value::Array(h.iter().map(|&(tick, item, n)| json!({"tick": tick, "item": name(item), "items": n})).collect());
        Value::Array(
            self.every
                .iter()
                .map(|(id, d)| {
                    let sizes: Vec<Value> = items.iter().zip(&world.inserters[d.inserter].hand_size_of).map(|(item, n)| json!([item, n])).collect();
                    json!({"id": id, "hands": hands(&d.hands), "pickups": hands(&d.pickups), "hand_ends": d.hand_ends, "last_tick": d.last_tick, "hand_sizes": sizes})
                })
                .collect(),
        )
    }
}
