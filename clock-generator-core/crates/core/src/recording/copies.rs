//! What the lanes verdict reads of a run of the copies (shared-lane-verdict.ts `copyLaneTakes` 142-280, shared-lane-model.ts
//! `DropRecorder` 302-335): recorders ticked after the inserters' update and before the machines, put in at tick 0. Off
//! (None in `World`) for every run that does not ask for them.

use serde_json::{json, Value};

use crate::config::{Config, Labels};
use crate::copies::{LaneRow, COPY_NUMBER_STRIDE};
use crate::world::{Drop, Inserter, Item, Pickup, World, InserterPhase};

/// A hand put down or picked up: (tick, item, items); the item None where the hand held none before (`""`)
pub(crate) type Hand = (i64, Option<Item>, f64);

/// `DropRecorder`: the hands an inserter puts down, from what it has dropped; its pickups and the ticks its hand ends
#[derive(Debug, Clone)]
pub(crate) struct Drops {
    pub(crate) inserter: usize,
    dropped: f64,
    held: Option<Item>,
    quantity: f64,
    pub(crate) hands: Vec<Hand>,
    pub(crate) pickups: Vec<Hand>,
    pub(crate) hand_ends: Vec<i64>,
    pub(crate) last_tick: i64,
}

impl Drops {
    pub(crate) fn of(inserter: usize, a: &Inserter) -> Drops {
        Drops {
            inserter,
            dropped: a.items_dropped,
            held: a.held.map(|h| h.0),
            quantity: a.held.map_or(0.0, |h| h.1),
            hands: vec![],
            pickups: vec![],
            hand_ends: vec![],
            last_tick: 0,
        }
    }

    pub(crate) fn tick(&mut self, a: &Inserter, tick: i64) {
        self.last_tick = tick;
        let dropped = a.items_dropped;
        let put_down = dropped > self.dropped;
        if put_down {
            self.hands.push((tick, self.held, dropped - self.dropped));
        }
        self.dropped = dropped;
        let quantity = a.held.map_or(0.0, |h| h.1);
        if let Some((item, _)) = a.held.filter(|_| quantity > self.quantity) {
            self.pickups.push((tick, Some(item), quantity - self.quantity));
        }
        if self.quantity > 0.0 && quantity == 0.0 && put_down {
            self.hand_ends.push(tick);
        }
        self.quantity = quantity;
        self.held = a.held.map(|h| h.0).or(self.held);
    }
}

/// `recordStops`: one taker of the rows that takes from a belt
#[derive(Debug, Clone)]
struct Stops {
    copy: u64,
    inserter_id: String,
    inserter: usize,
    /// Its stock on each lane, by the lane's item (a later lane of the same item replaces an earlier, as `Map.set`)
    reaches: Vec<(Item, usize)>,
    machine: Option<usize>,
    held: f64,
    stopped: Vec<(i64, Item, &'static str)>,
    /// Its pickup ticks by item, the items in the order first taken
    pickups: Vec<(Item, Vec<i64>)>,
}

/// The recorders of a run of the copies
#[derive(Debug, Clone)]
pub struct CopiesRecord {
    pub(crate) trace: Option<crate::copies_trace::Trace>,
    /// The takers' drop recorders in the reaches' order (`installSharedLanes`): (copy, config's inserter id, recorder)
    takers: Vec<(u64, String, Drops)>,
    /// Per row: (belt number, lane, the lane's item name), and the row's takers by index into `takers`
    rows: Vec<((u64, u8, crate::ItemRef), Vec<Option<usize>>)>,
    /// Every machine: (copy, config's number, machine, crafts seen, (tick, crafts) where they rose)
    machines: Vec<(u64, u64, usize, i64, Vec<(i64, i64)>)>,
    /// Every copy's output inserter: (copy, config's number, recorder)
    outputs: Vec<(u64, u64, Drops)>,
    /// The target's item, where the ends are known
    target: Option<Item>,
    stops: Vec<Stops>,
    /// The tick of the last tick recorded, every tick, takers or none: the ticker of `copiesSpanOf` and `ladderRunOf`
    /// (shared-lane-verdict.ts 1072, 1108). `last_tick` is the takers' latest, as `copyLaneTakes` reads it; the two are
    /// one where there is a taker, and `last_tick` is 0 where there is none
    run_last_tick: i64,
}

fn number_of(id: &str) -> Result<u64, String> {
    id.rsplit_once(':').and_then(|(_, n)| n.parse().ok()).ok_or(format!("an entity id with no number: {id}"))
}

impl CopiesRecord {
    pub(crate) fn continuation_clone_bytes(&self) -> usize {
        use crate::world::clone_bytes::slice_bytes;
        let drops_bytes = |drops: &Drops| slice_bytes(&drops.hands) + slice_bytes(&drops.pickups) + slice_bytes(&drops.hand_ends);
        std::mem::size_of::<Self>() + slice_bytes(&self.takers)
            + self.takers.iter().map(|(_, id, drops)| id.len() + drops_bytes(drops)).sum::<usize>()
            + slice_bytes(&self.rows) + self.rows.iter().map(|((_, _, item), takers)| item.name.len() + slice_bytes(takers)).sum::<usize>()
            + slice_bytes(&self.machines) + self.machines.iter().map(|(_, _, _, _, readings)| slice_bytes(readings)).sum::<usize>()
            + slice_bytes(&self.outputs) + self.outputs.iter().map(|(_, _, drops)| drops_bytes(drops)).sum::<usize>()
            + slice_bytes(&self.stops) + self.stops.iter().map(|stops| stops.inserter_id.len()
                + slice_bytes(&stops.reaches) + slice_bytes(&stops.stopped) + slice_bytes(&stops.pickups)
                + stops.pickups.iter().map(|(_, ticks)| slice_bytes(ticks)).sum::<usize>()).sum::<usize>()
    }

    /// Puts the recorders in, at tick 0, after the shared lanes: `config` is the one-copy config, `ends` the target's item
    /// and the config's output inserter numbers (`outputEndsOf`; None where they cannot be worked out)
    pub fn of(world: &World, labels: &Labels, config: &Config, rows: &[LaneRow], ends: Option<&(crate::ItemRef, Vec<u64>)>) -> Result<CopiesRecord, String> {
        if world.tick != 0 {
            return Err("The recorders go in before the first tick".into());
        }
        let index_of = |id: &str| labels.inserters.iter().position(|(i, _)| i == id);
        let item_of = |name: &crate::ItemRef| world.items.iter().position(|i| i == name);
        // the takers in the order the rows first name them (the reaches' Map), each once
        let mut takers: Vec<(u64, String, Drops)> = Vec::new();
        let mut row_takers = Vec::new();
        for row in rows {
            let belt = config.belts.iter().find(|b| b.id == row.belt_id).ok_or(format!("a row of belt {}, which the config has not", row.belt_id))?;
            let item = belt.lanes.get(row.lane as usize - 1).and_then(|l| l.ingredient.clone()).ok_or("shared belt lane has no item")?;
            let mut of_row = Vec::new();
            for t in &row.takers {
                let n = number_of(&t.inserter_id)?;
                let id = format!("inserter:{}", t.copy * COPY_NUMBER_STRIDE + n);
                let k = index_of(&id).ok_or(format!("No inserter {id} in the simulation"))?;
                let at = match takers.iter().position(|(_, _, d)| d.inserter == k) {
                    Some(at) => at,
                    None => {
                        takers.push((t.copy, t.inserter_id.clone(), Drops::of(k, &world.inserters[k])));
                        takers.len() - 1
                    }
                };
                of_row.push(Some(at));
            }
            row_takers.push(((row.belt_id, row.lane, item), of_row));
        }
        let machines = labels
            .machines
            .iter()
            .enumerate()
            .map(|(m, id)| Ok((number_of(id)? / COPY_NUMBER_STRIDE, number_of(id)? % COPY_NUMBER_STRIDE, m, world.machines[m].craft_count, vec![])))
            .collect::<Result<Vec<_>, String>>()?;
        let mut outputs = Vec::new();
        if let Some((_, ids)) = ends {
            for (k, (_, number)) in labels.inserters.iter().enumerate() {
                if ids.contains(&(number % COPY_NUMBER_STRIDE)) {
                    outputs.push((number / COPY_NUMBER_STRIDE, number % COPY_NUMBER_STRIDE, Drops::of(k, &world.inserters[k])));
                }
            }
        }
        // the stop recorder: every inserter of the context that is a taker of a row and takes from a belt
        let named: Vec<(u64, String)> = rows.iter().flat_map(|r| r.takers.iter().map(|t| (t.copy, t.inserter_id.clone()))).collect();
        let mut stops = Vec::new();
        for (k, (_, number)) in labels.inserters.iter().enumerate() {
            let (copy, inserter_id) = (number / COPY_NUMBER_STRIDE, format!("inserter:{}", number % COPY_NUMBER_STRIDE));
            if !named.iter().any(|(c, i)| *c == copy && *i == inserter_id) {
                continue;
            }
            let Pickup::Belt { belt, stocks, .. } = &world.inserters[k].pickup else { continue };
            let belt_number = number_of(&labels.belts[*belt])? % COPY_NUMBER_STRIDE;
            let lanes = config.belts.iter().find(|b| b.id == belt_number).map(|b| &b.lanes);
            let mut reaches: Vec<(Item, usize)> = Vec::new();
            for (lane, &stock) in stocks.iter().enumerate() {
                let Some(name) = lanes.and_then(|l| l.get(lane)).and_then(|l| l.ingredient.as_ref()) else { continue };
                let Some(item) = item_of(name) else { continue };
                match reaches.iter_mut().find(|r| r.0 == item) {
                    Some(r) => r.1 = stock,
                    None => reaches.push((item, stock)),
                }
            }
            let machine = match &world.inserters[k].drop {
                Drop::Machine { machine, .. } => Some(*machine),
                _ => None,
            };
            stops.push(Stops { copy, inserter_id, inserter: k, reaches, machine, held: 0.0, stopped: vec![], pickups: vec![] });
        }
        let target = ends.and_then(|(item, _)| item_of(item));
        Ok(CopiesRecord { trace: None, takers, rows: row_takers, machines, outputs, target, stops, run_last_tick: 0 })
    }

    /// A record of no taker, machine or output inserter: the ticker alone (tests)
    #[cfg(test)]
    pub(crate) fn ticker_only() -> CopiesRecord {
        CopiesRecord { trace: None, takers: vec![], rows: vec![], machines: vec![], outputs: vec![], target: None, stops: vec![], run_last_tick: 0 }
    }

    /// `recordCopiesMade`'s recorders alone (each machine's crafts, each output inserter's drops), for a run that reads
    /// only `made` (`go_on_at` without the member `copies`)
    pub fn made_only(mut self) -> CopiesRecord {
        self.takers.clear();
        self.rows.clear();
        self.stops.clear();
        self
    }

    /// `made` as it stands, each entry's counts as one flat list `[tick, amount, tick, amount, ...]` in place of
    /// `{tick, amount}` objects (the member `copies_at_ends`, whose ends hold up to 300,000 counts,
    /// too many to write as objects)
    pub fn made_flat(&self) -> Value {
        let mut made: Vec<Value> = self
            .machines
            .iter()
            .map(|(copy, id, _, _, counts)| {
                let flat: Vec<Value> = counts.iter().flat_map(|&(tick, n)| [json!(tick), json!(n)]).collect();
                json!({"copy": copy, "kind": "machine", "id": id, "counts": flat})
            })
            .collect();
        for (copy, id, d) in &self.outputs {
            let flat: Vec<Value> = d.hands.iter().filter(|h| h.1.is_some() && h.1 == self.target).flat_map(|&(tick, _, n)| [json!(tick), json!(n)]).collect();
            made.push(json!({"copy": copy, "kind": "output_inserter", "id": id, "counts": flat}));
        }
        Value::Array(made)
    }

    /// The last tick recorded (`run_last_tick`)
    pub fn run_last_tick(&self) -> i64 {
        self.run_last_tick
    }

        /// One tick, after the inserters' update and before the machines
    pub fn tick(&mut self, world: &mut World) {
        if let Some(trace) = &mut self.trace { trace.after_inserters(world); }
        let tick = world.tick;
        self.run_last_tick = tick;
        for (_, _, d) in &mut self.takers {
            d.tick(&world.inserters[d.inserter], tick);
        }
        for (_, _, m, seen, counts) in &mut self.machines {
            let crafts = world.machines[*m].craft_count;
            if crafts > *seen {
                counts.push((tick, crafts - *seen));
            }
            *seen = crafts;
        }
        for (_, _, d) in &mut self.outputs {
            d.tick(&world.inserters[d.inserter], tick);
        }
        for s in &mut self.stops {
            let a = &world.inserters[s.inserter];
            let held = a.held.map_or(0.0, |h| h.1);
            let item = a.held.map(|h| h.0);
            if let Some(item) = item.filter(|_| held > s.held) {
                match s.pickups.iter_mut().find(|p| p.0 == item) {
                    Some(p) => p.1.push(tick),
                    None => s.pickups.push((item, vec![tick])),
                }
            }
            if let Some(item) = item.filter(|_| held > 0.0 && held == s.held && (a.status == InserterPhase::Pickup || a.status == InserterPhase::WaitingForSink)) {
                let reach = s.reaches.iter().find(|r| r.0 == item).map(|r| r.1);
                let stop = if reach.is_some_and(|r| world.belts.stock_shows_nothing(r, tick)) {
                    "lane_empty"
                } else if s.machine.is_some_and(|m| world.machines[m].output_blocked()) {
                    "machine_full"
                } else {
                    "other"
                };
                s.stopped.push((tick, item, stop));
            }
            s.held = held;
        }
    }

    /// What `copyLaneTakes` returns, in its shape (no `output_belt`: a config that states one is refused before a run),
    /// and last `run_last_tick`, which `copiesRunOf` reads in place of `last_tick`
    pub fn value(&self, items: &[crate::ItemRef]) -> Value {
        let name = |i: Option<Item>| i.map(|i| &items[i]);
        let hands = |h: &[Hand]| Value::Array(h.iter().map(|&(tick, item, n)| json!({"tick": tick, "item": name(item), "items": n})).collect());
        let mut last_tick = 0;
        let mut takes = Vec::new();
        for ((belt_id, lane, item), of_row) in &self.rows {
            for &at in of_row.iter().flatten() {
                let (copy, inserter_id, d) = &self.takers[at];
                last_tick = last_tick.max(d.last_tick);
                let of_item: Vec<Hand> = d.hands.iter().copied().filter(|h| name(h.1) == Some(item)).collect();
                takes.push(json!({"belt_id": belt_id, "lane": lane, "item": item, "copy": copy, "inserter_id": inserter_id, "hands": hands(&of_item)}));
            }
        }
        let mut made: Vec<Value> = self
            .machines
            .iter()
            .map(|(copy, id, _, _, counts)| {
                let counts: Vec<Value> = counts.iter().map(|&(tick, n)| json!({"tick": tick, "amount": n})).collect();
                json!({"copy": copy, "kind": "machine", "id": id, "counts": counts})
            })
            .collect();
        for (copy, id, d) in &self.outputs {
            let counts: Vec<Value> = d.hands.iter().filter(|h| h.1.is_some() && h.1 == self.target).map(|&(tick, _, n)| json!({"tick": tick, "amount": n})).collect();
            made.push(json!({"copy": copy, "kind": "output_inserter", "id": id, "counts": counts}));
        }
        let stops: Vec<Value> = self
            .stops
            .iter()
            .map(|s| {
                let stopped: Vec<Value> = s.stopped.iter().map(|&(tick, item, stop)| json!({"tick": tick, "item": items[item], "stop": stop})).collect();
                let pickups: Vec<Value> = s.pickups.iter().map(|(item, ticks)| json!([items[*item], ticks])).collect();
                json!({"copy": s.copy, "inserter_id": s.inserter_id, "stopped": stopped, "pickups": pickups})
            })
            .collect();
        let taker_hands: Vec<Value> = self.takers.iter().map(|(copy, id, d)| json!([format!("{copy}|{id}"), hands(&d.hands)])).collect();
        json!({"takes": takes, "made": made, "last_tick": last_tick, "stops": stops, "taker_hands": taker_hands, "run_last_tick": self.run_last_tick})
    }
}
