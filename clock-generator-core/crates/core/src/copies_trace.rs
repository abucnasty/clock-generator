//! Selected state of a run of the copies at the game's recording boundary. A trace uses the
//! installed lanes, original clock controls and the same supply gate as a loss trial.
use serde::Deserialize;
use serde_json::{json, Value};

use crate::config::Labels;
use crate::loss::{self, Loss};
use crate::plan::PlanBuild;
use crate::world::{ControlKind, World};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Column {
    Stock { machine: String, item: String },
    Progress(String),
    Bonus(String),
    Hand(String),
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "phase", rename_all = "snake_case")]
pub enum Start {
    AfterInserters { first_tick: i64 },
    AfterRun { settle: usize, clock_place: Option<i64> },
}

#[derive(Debug, Clone, Deserialize)]
pub struct Supply {
    item: String,
    cut_after_row: usize,
    restore_after_row: usize,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Lane {
    index: usize,
    first_row: usize,
    last_row: usize,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Request {
    start: Start,
    rows: usize,
    columns: Vec<Column>,
    lane: Option<Lane>,
    supply: Option<Supply>,
}

#[derive(Debug, Clone)]
enum Read {
    Stock(usize, usize),
    Progress(usize),
    Bonus(usize),
    Hand(usize),
}

#[derive(Debug, Clone)]
pub struct Trace {
    request: Request,
    columns: Vec<Read>,
    rows: Vec<Value>,
}

impl Trace {
    pub fn new(request: &Request, world: &World, labels: &Labels) -> Result<Self, String> {
        let machine = |id: &str| labels.machines.iter().position(|m| m == id).ok_or_else(|| format!("copies trace: unknown machine {id}"));
        let item = |name: &str| world.items.iter().position(|i| i == name).ok_or_else(|| format!("copies trace: unknown item {name}"));
        let mut columns = Vec::new();
        for column in &request.columns {
            columns.push(match column {
                Column::Stock { machine: id, item: name } => Read::Stock(machine(id)?, item(name)?),
                Column::Progress(id) => Read::Progress(machine(id)?),
                Column::Bonus(id) => Read::Bonus(machine(id)?),
                Column::Hand(id) => Read::Hand(labels.inserters.iter().position(|(a, _)| a == id).ok_or_else(|| format!("copies trace: unknown inserter {id}"))?),
            });
        }
        if request.rows == 0 || request.rows > 1_000_000 {
            return Err("copies trace: rows must be between 1 and 1,000,000".into());
        }
        if let Some(lane) = &request.lane {
            if lane.index >= world.belts.shared_lanes.len() || lane.first_row > lane.last_row || lane.last_row >= request.rows {
                return Err("copies trace: invalid lane or row range".into());
            }
        }
        match request.start {
            Start::AfterInserters { first_tick } if first_tick <= 0 || first_tick > 1_000_000 || request.supply.is_some() =>
                return Err("copies trace: invalid opening tick or supply change during opening".into()),
            Start::AfterRun { settle, .. } if settle > 1_000_000 => return Err("copies trace: invalid settling interval".into()),
            _ => {}
        }
        if let Some(s) = &request.supply {
            item(&s.item)?;
            if s.cut_after_row >= s.restore_after_row || s.restore_after_row >= request.rows {
                return Err("copies trace: invalid supply change rows".into());
            }
        }
        Ok(Self { request: request.clone(), columns, rows: Vec::new() })
    }

    fn sample(&mut self, world: &mut World) {
        let columns: Vec<f64> = self.columns.iter().map(|c| match *c {
            Read::Stock(m, i) => world.machines[m].inventory.get(i),
            Read::Progress(m) => world.machines[m].seconds / world.machines[m].recipe_seconds,
            Read::Bonus(m) => world.machines[m].bonus_progress,
            Read::Hand(a) => world.inserters[a].held.map_or(0.0, |h| h.1),
        }).collect();
        let row = self.rows.len();
        let lane = self.request.lane.as_ref().filter(|l| l.first_row <= row && row <= l.last_row).map(|l| {
            let lane = &mut world.belts.shared_lanes[l.index];
            lane.advance_to(world.tick);
            let stacks: Vec<_> = lane.stacks.iter().map(|(x, count)| (x / 256.0, count)).collect();
            let hands: Vec<_> = lane.feeders.iter().map(|f| f.hand).collect();
            json!({"stacks": stacks, "feeders": hands})
        });
        self.rows.push(json!([columns, lane]));
    }

    pub fn after_inserters(&mut self, world: &mut World) {
        if let Start::AfterInserters { first_tick } = self.request.start {
            if self.rows.len() < self.request.rows && world.tick == first_tick + self.rows.len() as i64 {
                self.sample(world);
            }
        }
    }

    /// Continue exactly where the ordinary run ends. An opening trace has already collected
    /// the portion of its window that overlapped the fill, warm-up and measured run.
    pub fn finish(world: &mut World, labels: &Labels, build: &PlanBuild, lanes: &[loss::SharedEntry]) -> Result<Value, String> {
        let mut trace = world.copies_record.as_mut().and_then(|r| r.trace.take()).ok_or("copies trace: recorder missing")?;
        let end_of_run = world.tick;
        match trace.request.start {
            Start::AfterInserters { first_tick } => {
                let last_tick = first_tick + trace.request.rows as i64 - 1;
                world.copies_record.as_mut().unwrap().trace = Some(trace);
                while world.tick < last_tick { crate::step(world); }
                trace = world.copies_record.as_mut().unwrap().trace.take().unwrap();
            }
            Start::AfterRun { settle, clock_place } => {
                for _ in 0..settle { crate::step(world); }
                if let Some(place) = clock_place {
                    let (offset, period) = world.inserters.iter().find_map(|a| match a.control.kind {
                        ControlKind::Clock { offset, window_cycle_ticks, scale: 1, .. } => Some((offset, window_cycle_ticks)),
                        _ => None,
                    }).ok_or("copies trace: no whole-tick clock to align")?;
                    if !(0..period).contains(&place) { return Err("copies trace: clock place outside the period".into()); }
                    while (world.tick + offset).rem_euclid(period) != place { crate::step(world); }
                }
                let switch = trace.request.supply.as_ref().map(|s| {
                    let gates = loss::switch_of(world, labels, build, &Loss::Supply { item: s.item.clone() }, Some(lanes));
                    (gates, world.items.iter().position(|i| i == &s.item).unwrap(), s.cut_after_row, s.restore_after_row)
                });
                for row in 0..trace.request.rows {
                    trace.sample(world);
                    if let Some((gates, item, cut, restore)) = &switch {
                        if row == *cut || row == *restore { loss::set_gates(world, gates, *item, row == *cut); }
                    }
                    crate::step(world);
                }
            }
        }
        if trace.rows.len() != trace.request.rows { return Err(format!("copies trace: recorded {} of {} rows", trace.rows.len(), trace.request.rows)); }
        Ok(json!({"end_of_run": end_of_run, "rows": trace.rows}))
    }
}
