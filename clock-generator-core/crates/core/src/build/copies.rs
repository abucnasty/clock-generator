//! The copies of a build on the lanes they share (the copies config to world): the config with its later
//! copies (`copyEntriesOf`, crafting/sequence/build-copies.ts) and the rows' shared lanes put into the World of that
//! config in place of the takers' own stocks (`installSharedLanes`, crafting/shared-lanes/shared-lane-model.ts 378-423). What the
//! checked builds do not state (feeders, a lane end its role gives) is refused by name.
#![forbid(unsafe_code)]

use crate::belts::{SharedCaps, Stock};
use crate::config::{Config, Labels};
use crate::fraction::Fraction;
use crate::shared_lane::{FeederArgs, Ratio, SharedLane, SharedLaneArgs};
use crate::world::{Pickup, World};
use serde::Deserialize;
use serde_json::Value;
use crate::input::{OrderedJsonValue, Object};

type Res<T> = Result<T, String>;

/// `COPY_NUMBER_STRIDE`: the numbers of copy `k` are the config's plus `k` strides
pub const COPY_NUMBER_STRIDE: u64 = 100_000;

/// What one later copy holds (`BuildCopies.later`): every entity of the config, or the config's ids a part copy holds
#[derive(Debug, Clone, PartialEq)]
pub enum Holds {
    Whole,
    Part(Vec<String>),
}

impl Holds {
    /// `"whole"`, or the config's entity ids a part copy holds: the `ReadonlySet` as the corpus codec and the adapter's
    /// request write it, `{"~set": [id, ...]}`, or a bare list of them
    pub fn of(value: &OrderedJsonValue) -> Res<Holds> {
        let ids = |ids: &Vec<OrderedJsonValue>| ids.iter().map(|id| id.scalar().as_str().map(String::from).ok_or(format!("a part copy's id {id}"))).collect::<Res<_>>().map(Holds::Part);
        match value {
            OrderedJsonValue::Scalar(Value::String(s)) if s == "whole" => Ok(Holds::Whole),
            OrderedJsonValue::Array(list) => ids(list),
            OrderedJsonValue::Object(o) if o.0.len() == 1 => match o.get("~set") {
                Some(OrderedJsonValue::Array(list)) => ids(list),
                _ => Err(format!("a later copy {value}")),
            },
            other => Err(format!("a later copy {other}")),
        }
    }

    fn has(&self, id: &str) -> bool {
        match self {
            Holds::Whole => true,
            Holds::Part(ids) => ids.iter().any(|i| i == id),
        }
    }
}

/// The later copies of `build_copies` (`{"later": [...]}`)
pub fn later_of(build_copies: &OrderedJsonValue) -> Res<Vec<Holds>> {
    let o = build_copies.object().filter(|o| o.0.len() == 1).ok_or(format!("build_copies {build_copies}: not {{later}}"))?;
    o.get("later").and_then(OrderedJsonValue::array).ok_or(format!("build_copies {build_copies}: no later list"))?.iter().map(Holds::of).collect()
}

fn number(v: &OrderedJsonValue, what: &str) -> Res<u64> {
    v.scalar().as_f64().filter(|x| x.fract() == 0.0 && *x >= 0.0).map(|x| x as u64).ok_or(format!("{what}: an id {v}"))
}

/// `copyEntriesOf` for every later copy, appended to the config's own lists: the config value (before `parse_config`)
/// with each copy's belts, machines, chests and inserters after the config's, each id and each id it names moved to the
/// copy's numbers, every other member as it is
pub fn config_with_copies(config: &OrderedJsonValue, later: &[Holds]) -> Res<OrderedJsonValue> {
    let o = config.object().ok_or("a config that is not an object")?;
    let list = |key: &str| -> Vec<OrderedJsonValue> { o.get(key).and_then(OrderedJsonValue::array).cloned().unwrap_or_default() };
    let (belts, machines, chests, inserters) = (list("belts"), list("machines"), list("chests"), list("inserters"));
    let drills: Vec<OrderedJsonValue> = o.get("drills").and_then(|d| d.get("configs")).and_then(OrderedJsonValue::array).cloned().unwrap_or_default();
    let mut largest = 0;
    for (what, entries) in [("belt", &belts), ("machine", &machines), ("chest", &chests), ("drill", &drills)] {
        for e in entries {
            largest = largest.max(number(e.field("id"), what)?);
        }
    }
    for (k, a) in inserters.iter().enumerate() {
        largest = largest.max(if a.field("id").is_null() { k as u64 + 1 } else { number(a.field("id"), "inserter")? });
    }
    if largest >= COPY_NUMBER_STRIDE {
        return Err(format!("The copies of a run need the config's ids below {COPY_NUMBER_STRIDE}"));
    }
    let mut out = o.clone();
    let (mut all_belts, mut all_machines, mut all_chests, mut all_inserters) = (belts.clone(), machines.clone(), chests.clone(), inserters.clone());
    let mut all_drills = drills.clone();
    for (index, holds) in later.iter().enumerate() {
        let copy = index as u64 + 1;
        let moved = |n: u64| OrderedJsonValue::Scalar(Value::from(copy * COPY_NUMBER_STRIDE + n));
        let with_id = |e: &OrderedJsonValue, n: u64| -> Object {
            let mut m = e.object().cloned().unwrap_or_default();
            m.insert("id", moved(n));
            m
        };
        let end = |e: &OrderedJsonValue, what: &str| -> Res<OrderedJsonValue> { Ok(OrderedJsonValue::Object(with_id(e, number(e.field("id"), what)?))) };
        for b in &belts {
            let n = number(b.field("id"), "belt")?;
            if holds.has(&format!("belt:{n}")) {
                all_belts.push(OrderedJsonValue::Object(with_id(b, n)));
            }
        }
        for m in &machines {
            let n = number(m.field("id"), "machine")?;
            if holds.has(&format!("machine:{n}")) {
                let mut e = with_id(m, n);
                if let Some(t) = m.get("result_target").filter(|t| !t.is_null()) {
                    e.insert("result_target", end(t, "a result target")?);
                }
                all_machines.push(OrderedJsonValue::Object(e));
            }
        }
        for c in &chests {
            let n = number(c.field("id"), "chest")?;
            if holds.has(&format!("chest:{n}")) {
                all_chests.push(OrderedJsonValue::Object(with_id(c, n)));
            }
        }
        for (k, a) in inserters.iter().enumerate() {
            let n = if a.field("id").is_null() { k as u64 + 1 } else { number(a.field("id"), "inserter")? };
            if holds.has(&format!("inserter:{n}")) {
                let mut e = with_id(a, n);
                let from = a.field("source");
                let mut source = with_id(from, number(from.field("id"), "a source")?);
                if let Some(feeds) = from.get("splitter_feeds").and_then(OrderedJsonValue::array) {
                    let feeds = feeds.iter().map(|feed| {
                        let mut route = feed.object().cloned().ok_or("a splitter feed that is not an object")?;
                        route.insert("inserter", moved(number(feed.field("inserter"), "a splitter feeder")?));
                        route.insert("belt", moved(number(feed.field("belt"), "a splitter feed belt")?));
                        Ok(OrderedJsonValue::Object(route))
                    }).collect::<Res<Vec<_>>>()?;
                    source.insert("splitter_feeds", OrderedJsonValue::Array(feeds));
                }
                e.insert("source", OrderedJsonValue::Object(source));
                e.insert("sink", end(a.field("sink"), "a sink")?);
                all_inserters.push(OrderedJsonValue::Object(e));
            }
        }
        // the copy's drills, each with its target moved to the copy's (build-copies.ts 59)
        for d in &drills {
            let n = number(d.field("id"), "drill")?;
            if holds.has(&format!("drill:{n}")) {
                let mut e = with_id(d, n);
                e.insert("target", end(d.field("target"), "a drill's target")?);
                all_drills.push(OrderedJsonValue::Object(e));
            }
        }
    }
    if let Some(OrderedJsonValue::Object(d)) = o.get("drills") {
        let mut d = d.clone();
        d.insert("configs", OrderedJsonValue::Array(all_drills));
        out.insert("drills", OrderedJsonValue::Object(d));
    }
    out.insert("belts", OrderedJsonValue::Array(all_belts));
    out.insert("machines", OrderedJsonValue::Array(all_machines));
    if o.get("chests").is_some_and(|c| !c.is_null()) {
        out.insert("chests", OrderedJsonValue::Array(all_chests));
    }
    out.insert("inserters", OrderedJsonValue::Array(all_inserters));
    Ok(OrderedJsonValue::Object(out))
}

/// A taker of a row: the config's inserter it is a copy of, the copy, its reach on the lane in tiles from the entry
#[derive(Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub struct RowTaker {
    pub copy: u64,
    pub inserter_id: String,
    pub edge_tiles: f64,
    pub length_tiles: f64,
}

/// A row of the layout (`LaneRow`): one lane of a belt the copies take from, laid out from its entry
#[derive(Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub struct LaneRow {
    pub belt_id: u64,
    pub lane: u8,
    pub copies: u64,
    pub length_tiles: f64,
    pub takers: Vec<RowTaker>,
    /// The feeders of the lane (`SharedLaneFeeder`, `laneFeedersOf`): the shared lane's entry
    pub feeders: Option<Vec<RowFeeder>>,
    // labels installSharedLanes does not read
    pub flow: Option<Value>,
    pub step_tiles: Option<f64>,
    pub step_stated: Option<bool>,
}

/// A feeder of a row (`SharedLaneFeeder`, shared-lane-model.ts 103-106): an outside supply inserter dropping on the lane,
/// its spot in tiles downstream of the most upstream one (the lane's entry)
#[derive(Deserialize, Debug, Clone, Copy)]
#[serde(deny_unknown_fields)]
pub struct RowFeeder {
    pub spot_tiles: f64,
    pub hand_items: f64,
    /// What it puts down at once; the lane's stack size where a request leaves it out
    pub drop_items: Option<f64>,
    pub rotation_ticks: f64,
    pub pickup_ticks: f64,
}

/// The rows of a layout (`SharedLaneLayout.rows`)
pub fn rows_of(layout: &OrderedJsonValue) -> Res<Vec<LaneRow>> {
    layout.get("rows").ok_or("a layout with no rows")?.decode().map_err(|e| format!("a layout row: {e}"))
}

/// A run of the copies (`runOnSharedLanes`) as the core makes it: the run's config with the layout's later copies
/// (`config_with_copies`, parsed) and the layout's rows, which `install_shared_lanes` puts in
pub struct Copies {
    pub all: Config,
    pub rows: Vec<LaneRow>,
    /// The copies record's own config (`runOnSharedLanes`' `config`), where the layout carries it as its member `config`
    pub record: Option<Config>,
    pub trace: Option<crate::copies_trace::Request>,
    pub read_output_key: bool,
    /// Omitted uses the plan’s output ends. Null records machines alone. Otherwise record the supplied item and inserters.
    pub record_ends: Option<Option<(crate::ItemRef, Vec<u64>)>>,
    /// Replay the exact final lane keys, accounting and cuts, optionally exercising the full warm-up.
    pub lane_observation: Option<LaneObservation>,
    /// The copies the run holds: the config's own and its later copies
    pub copies: usize,
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LaneObservation {
    pub full_warmup: bool,
}

impl Copies {
    /// From the run's config value and a copies record's layout (`{rows, copies: {later}, config?}`; `config` is the
    /// copies record's config, which `installSharedLanes` reads)
    pub fn of(config: &OrderedJsonValue, layout: &OrderedJsonValue) -> Res<Copies> {
        // `runOnSharedLanes` runs on `withoutOutsideSupply(config)`: not ported, refused where it would drop an inserter
        // (`outside_supply_of` below names the inserters it would drop)
        let run_value = config.clone().value();
        let supply = outside_supply_of(&run_value);
        if !supply.is_empty() {
            let numbers: Vec<String> = supply.iter().map(|k| (k + 1).to_string()).collect();
            return Err(format!("a copies record's config with outside supply (withoutOutsideSupply, not ported): inserters at places {}", numbers.join(", ")));
        }
        let record = match layout.get("config") {
            None | Some(OrderedJsonValue::Scalar(Value::Null)) => None,
            Some(v) => Some(record_config_of(&run_value, v)?),
        };
        let later = later_of(layout.get("copies").ok_or("a layout with no copies")?)?;
        let all = crate::config::config_of_input(&config_with_copies(config, &later)?)?;
        let trace = layout.get("trace").map(OrderedJsonValue::decode).transpose().map_err(|e| format!("copies trace: {e}"))?;
        let read_output_key = layout.get("read_output_key").map(|v| v.scalar().as_bool().ok_or("copies: read_output_key must be boolean")).transpose()?.unwrap_or(false);
        let lane_observation = layout.get("lane_observation").map(OrderedJsonValue::decode).transpose().map_err(|e| format!("lane observation: {e}"))?;
        let record_ends = layout.get("record_ends").map(OrderedJsonValue::decode).transpose().map_err(|e| format!("copies record ends: {e}"))?;
        Ok(Copies { all, rows: rows_of(layout)?, record, trace, read_output_key, record_ends, lane_observation, copies: 1 + later.len() })
    }

    /// The config the install of the shared lanes and the output belt reads (`installSharedLanes(context, clocked,
    /// rows)`, shared-lane-model.ts 451-460): the copies record's where it is given, else the run's own, which the
    /// seam's `buildAsBuiltConfig` makes from it by setting the controls alone (crafting/trial/trial.ts 1850-1920)
    pub fn install_config<'a>(&'a self, run: &'a Config) -> &'a Config {
        self.record.as_ref().unwrap_or(run)
    }
}

/// The copies record's config, read for the install: refused by name where it holds outside supply, or where it parts
/// from the run's config on what the run's world holds of it (`belts`, `setpoint`, each inserter's number and sink).
/// `installSharedLanes` reads the lanes' belt speed and the output inserters' belt tier from the run's world and the rest
/// from the record's config; no generator run parts the two there (the seam's config is the record's with its controls
/// set), so only the members the world does not hold (`output_belt`) may part.
fn record_config_of(run: &Value, input: &OrderedJsonValue) -> Res<Config> {
    let mut input = input.clone();
    input.strip_undefined()?;
    let record = input.clone().value();
    let supply = outside_supply_of(&record);
    if !supply.is_empty() {
        let numbers: Vec<String> = supply.iter().map(|k| (k + 1).to_string()).collect();
        return Err(format!("a copies record's config with outside supply (withoutOutsideSupply, not ported): inserters at places {}", numbers.join(", ")));
    }
    let numbers_and_sinks = |c: &Value| -> Vec<(Value, Value)> {
        c.get("inserters")
            .and_then(Value::as_array)
            .map(|list| {
                list.iter()
                    .enumerate()
                    .map(|(k, a)| (a.get("id").filter(|v| !v.is_null()).cloned().unwrap_or_else(|| Value::from(k as u64 + 1)), a.get("sink").cloned().unwrap_or(Value::Null)))
                    .collect()
            })
            .unwrap_or_default()
    };
    let mut parts = Vec::new();
    for member in ["belts", "setpoint"] {
        if run.get(member) != record.get(member) {
            parts.push(member);
        }
    }
    if numbers_and_sinks(run) != numbers_and_sinks(&record) {
        parts.push("the inserters' numbers and sinks");
    }
    if !parts.is_empty() {
        return Err(format!("a copies record whose config parts from the run's on {} (the run's world and the record's lanes; no generator run makes the pair)", parts.join(", ")));
    }
    crate::config::config_of_input(&input)
}

/// `outsideSupplyOf(config).inserters` (config/outside-supply.ts) on a config value: the places in `inserters` of
/// each inserter from a chest nothing drops into (no inserter, no machine that places its results, no drill) onto a belt;
/// from a buffer chest only where every inserter that takes from it fills a belt so. An inserter with enable windows of
/// its own (CLOCKED) is part of the build
pub fn outside_supply_of(config: &Value) -> Vec<usize> {
    let list = |v: Option<&Value>| v.and_then(Value::as_array).cloned().unwrap_or_default();
    let inserters = list(config.get("inserters"));
    let chests = list(config.get("chests"));
    let is_chest = |end: &Value| end.get("type").and_then(Value::as_str) == Some("chest");
    // ids compared as numbers (a JavaScript Set of numbers)
    let id = |v: &Value| v["id"].as_f64();
    let mut filled: Vec<Option<f64>> = Vec::new();
    for a in &inserters {
        if is_chest(&a["sink"]) {
            filled.push(id(&a["sink"]));
        }
    }
    for m in list(config.get("machines")) {
        if let Some(t) = m.get("result_target").filter(|t| is_chest(t)) {
            filled.push(id(t));
        }
    }
    for d in list(config.get("drills").and_then(|d| d.get("configs"))) {
        if is_chest(&d["target"]) {
            filled.push(id(&d["target"]));
        }
    }
    let fills_belt = |a: &Value| is_chest(&a["source"]) && a["sink"].get("type").and_then(Value::as_str) == Some("belt") && !filled.contains(&id(&a["source"]));
    let apart = |chest: Option<f64>| !filled.contains(&chest) && inserters.iter().all(|a| !is_chest(&a["source"]) || id(&a["source"]) != chest || fills_belt(a));
    let buffer = |chest: Option<f64>| chests.iter().any(|c| id(c) == chest && c.get("type").and_then(Value::as_str) == Some("buffer-chest"));
    let own_windows = |a: &Value| a.pointer("/overrides/enable_control/mode").and_then(Value::as_str) == Some("CLOCKED");
    inserters.iter().enumerate().filter(|(_, a)| fills_belt(a) && !own_windows(a) && (!buffer(id(&a["source"])) || apart(id(&a["source"])))).map(|(k, _)| k).collect()
}

pub use crate::execution::loss::trial_lanes;

/// `twinOf` (build-copies.ts): the config's entity a copy's is a copy of, by its number less the copy's strides
pub fn twin_of(id: &str) -> String {
    match id.rsplit_once(':').and_then(|(kind, n)| n.parse::<u64>().ok().map(|n| (kind, n))) {
        Some((kind, n)) => format!("{kind}:{}", n % COPY_NUMBER_STRIDE),
        None => id.to_string(),
    }
}

/// The engine's belt speed of a belt prototype (belt-speed.ts `beltSpeedOf`)
fn belt_speed_of(kind: &str) -> Res<f64> {
    match kind {
        "transport-belt" => Ok(15.0),
        "fast-transport-belt" => Ok(30.0),
        "express-transport-belt" => Ok(45.0),
        "turbo-transport-belt" => Ok(60.0),
        other => Err(format!("{other} is not a belt of the game")),
    }
}

/// `ratioOf(laneItemsPerSecond(speed, stack))`: half the belt's speed times the stack size, reduced
fn lane_capacity(belt_speed: f64, stack_size: f64) -> Res<Ratio> {
    let f: Fraction = Fraction::parse(belt_speed)?.div(&Fraction::parse(2.0)?)?.mul(&Fraction::parse(stack_size)?)?;
    Ok(Ratio { numerator: f.numerator(), denominator: f.denominator() })
}

/// `installSharedLanes` on a World of the config with its copies (`config_with_copies`), before its first tick: each row's
/// lane as one `SharedLane`, each taker's reach on it in place of its own stock on that lane
pub fn install_shared_lanes(world: &mut World, labels: &Labels, config: &Config, rows: &[LaneRow]) -> Res<()> {
    if world.tick != 0 {
        return Err("The shared lanes go in before the first tick".into());
    }
    if !world.belts.shared_lanes.is_empty() {
        return Err("shared lanes put in twice".into());
    }
    // each taker's reaches by the run's inserter, in the order the rows first name it: (inserter id, [(lane 1 or 2, shared lane, edge, length)])
    let mut reaches: Vec<(String, Vec<(u8, usize, f64, f64)>)> = Vec::new();
    for row in rows {
        let args = lane_args(config, row)?;
        let feeder_count = args.feeders.len();
        let lane = SharedLane::new(args);
        let index = world.belts.shared_lanes.len();
        for taker in &row.takers {
            let n: u64 = taker.inserter_id.strip_prefix("inserter:").and_then(|n| n.parse().ok()).ok_or(format!("a taker {}", taker.inserter_id))?;
            let id = format!("inserter:{}", taker.copy * COPY_NUMBER_STRIDE + n);
            // reachOf
            let edge = (taker.edge_tiles * 256.0).round();
            let length = (taker.length_tiles * 256.0).round();
            if !(edge - length >= 0.0 && edge <= lane.end) {
                return Err(format!("A reach of {}-{} tiles is not on a lane of {} tiles", taker.edge_tiles - taker.length_tiles, taker.edge_tiles, lane.end / 256.0));
            }
            match reaches.iter_mut().find(|(i, _)| *i == id) {
                Some((_, of)) => match of.iter_mut().find(|r| r.0 == row.lane) {
                    Some(r) => *r = (row.lane, index, edge, length),
                    None => of.push((row.lane, index, edge, length)),
                },
                None => reaches.push((id, vec![(row.lane, index, edge, length)])),
            }
        }
        // the raw record's slots: the stacks, and for a lane in lines its lists (the reaches on it are counted below, once every
        // taker's reach is in)
        let lines = lane.cuts.as_ref().map_or(0, |c| c.len() + 1);
        world.belts.shared_caps.push(SharedCaps {
            stacks: lane.most_stacks(),
            active: lines,
            taken_at: 0,
            put_on_at: if lines > 0 { feeder_count + 1 } else { 0 },
        });
        world.belts.shared_lanes.push(lane);
    }
    for (id, of) in &reaches {
        let k = labels.inserters.iter().position(|(i, _)| i == id).ok_or(format!("No inserter {id} in the simulation"))?;
        let Pickup::Belt { stocks, .. } = &world.inserters[k].pickup else {
            return Err(format!("{id} does not take from a belt"));
        };
        for (lane_index, &s) in stocks.clone().iter().enumerate() {
            if let Some(&(_, shared, edge, length)) = of.iter().find(|r| r.0 as usize == lane_index + 1) {
                world.belts.stocks[s] = Stock::Reach { lane: shared, edge, length, last_take_tick: f64::NEG_INFINITY };
                world.belts.stock_caps[s] = 0;
            }
        }
    }
    // as the build description has it: a lane in lines has a taken_at slot for each reach on it
    for (k, caps) in world.belts.shared_caps.iter_mut().enumerate() {
        if world.belts.shared_lanes[k].cuts.is_some() {
            caps.taken_at = world.belts.stocks.iter().filter(|s| matches!(s, Stock::Reach { lane, .. } if *lane == k)).count();
        }
    }
    Ok(())
}

/// `installSharedLanes` whole on a World of the config with its copies at tick 0: the rows' lanes, then the output belt
/// (`installOutputBelt`, output-belt-run.ts 301-304), both from the config it reads (`Copies::install_config`), the
/// output lines at the copies the run holds (`1 + later.len()`). A run of the copies calls this before its first tick.
pub fn install(world: &mut World, labels: &mut Labels, run: &Config, copies: &Copies) -> Res<crate::output_belt_config::Outcome> {
    let config = copies.install_config(run);
    install_shared_lanes(world, labels, config, &copies.rows)?;
    crate::output_belt_config::install_copies(world, labels, config, copies.copies)
}

/// The fed lanes of a run of the copies made once before the run: a lane its feeders do
/// not fill is refused with the TypeScript's text (`The feeders never filled the lane`, state/shared-lane.ts 296)
pub fn feeders_fill(config: &Config, rows: &[LaneRow]) -> Res<()> {
    for row in rows.iter().filter(|r| r.feeders.as_ref().is_some_and(|f| !f.is_empty())) {
        SharedLane::try_new(lane_args(config, row)?)?;
    }
    Ok(())
}

/// A row's `SharedLane` arguments (`installSharedLanes` 389-400) on the config with its copies
fn lane_args(config: &Config, row: &LaneRow) -> Res<SharedLaneArgs> {
    {
        let belt = config.belts.iter().find(|b| b.id == row.belt_id).ok_or(format!("a row of belt {}, which the config has not", row.belt_id))?;
        let lane_config = (row.lane as usize).checked_sub(1).and_then(|k| belt.lanes.get(k)).ok_or(format!("Lane {} of belt {} is not in the config", row.lane, row.belt_id))?;
        // installSharedLanes 398: the row's feeders, where it has them, as the lane's entry
        let feeders: Vec<FeederArgs> = row
            .feeders
            .iter()
            .flatten()
            .map(|f| FeederArgs { spot_tiles: f.spot_tiles, hand_items: f.hand_items, drop_items: f.drop_items.unwrap_or(lane_config.stack_size), rotation_ticks: f.rotation_ticks, pickup_ticks: f.pickup_ticks })
            .collect();
        if !feeders.iter().all(|f| f.hand_items > 0.0 && f.drop_items > 0.0 && f.rotation_ticks >= 0.0 && f.pickup_ticks >= 0.0) {
            return Err(format!("belt {} lane {}: A feeder carries a hand and turns forwards", row.belt_id, row.lane));
        }
        // laneFactsOf: a stated end as it is; the end a lane's role gives is not ported
        let infinite = match lane_config.lane_end.as_ref().map(|e| e.kind.as_str()) {
            Some("dead_end") => false,
            Some("infinite") => true,
            Some(other) => return Err(format!("belt {} lane {}: a shared lane of a {other} end", row.belt_id, row.lane)),
            None => return Err(format!("belt {} lane {}: a shared lane whose end its role gives (laneRolesOf, not ported)", row.belt_id, row.lane)),
        };
        let belt_speed = belt_speed_of(&belt.kind)?;
        // laneStackFor: the lane's own stack size
        let capacity_stack = belt.lanes[row.lane as usize - 1].stack_size;
        let stack_size = lane_config.stack_size;
        // the lines run to a dead end only: a lane with another end runs as one line, whatever entrances it states
        let cuts_tiles = if infinite { None } else { line_ends_of(row, lane_config.underground_entrances.as_deref())? };
        if let Some(cuts) = &cuts_tiles {
            check_line_ends(cuts, row.length_tiles)?;
        }
        let args = SharedLaneArgs {
            speed: belt_speed / 15.0 * 8.0,
            stack_size,
            supply: match lane_config.supply_rate.as_ref().and_then(Value::as_f64) {
                Some(rate) => {
                    let fraction = Fraction::parse(rate)?;
                    Ratio { numerator: fraction.numerator(), denominator: fraction.denominator() }
                }
                None => lane_capacity(belt_speed, capacity_stack)?,
            },
            infinite_end: if infinite { Some(lane_capacity(belt_speed, stack_size)?) } else { None },
            length_tiles: row.length_tiles,
            feeders,
            cuts_tiles,
        };
        Ok(args)
    }
}

/// `lineEndsOf` (shared-lane-layout.ts): where a row's lane is cut into lines, in tiles from its entry, from the lane's
/// underground entrances, stated in tiles from the middle of copy 1's pickup tile (the row's first taker). An entrance at
/// or upstream of the entry is left out, and so is one at or past the lane's end, which a config planned with fewer copies
/// still states. None for a lane with none left or a row of one copy.
pub fn line_ends_of(row: &LaneRow, entrances: Option<&[f64]>) -> Res<Option<Vec<f64>>> {
    let Some(entrances) = entrances else { return Ok(None) };
    if row.copies < 2 {
        return Ok(None);
    }
    let first = row.takers.first().ok_or(format!("Lane {} of belt {}: a row with no taker", row.lane, row.belt_id))?;
    let middle = first.edge_tiles - first.length_tiles / 2.0;
    let inside: Vec<f64> = entrances.iter().map(|entrance| middle + entrance).filter(|&cut| cut > 1e-9 && cut < row.length_tiles - 1e-9).collect();
    Ok(if inside.is_empty() { None } else { Some(inside) })
}

/// The SharedLane constructor's check of its lines (shared-lane.ts 202-204), made before the constructor so a lane the
/// TypeScript refuses is refused by name here, not a panic: each end rounded to 1/256 tiles, inside the lane, rising
fn check_line_ends(cuts_tiles: &[f64], length_tiles: f64) -> Res<()> {
    let end = (length_tiles * 256.0).round();
    let cuts: Vec<f64> = cuts_tiles.iter().map(|t| (t * 256.0).round()).collect();
    if cuts.iter().enumerate().all(|(at, &cut)| cut > 0.0 && cut < end && (at == 0 || cut > cuts[at - 1])) {
        Ok(())
    } else {
        Err(format!("The line ends of a lane of {} tiles go up inside it", end / 256.0))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn input(v: &Value) -> OrderedJsonValue { serde_json::from_value(v.clone()).unwrap() }

    fn later_of(v: &Value) -> Res<Vec<Holds>> { super::later_of(&input(v)) }

    fn with_copies(v: &Value, later: &[Holds]) -> Res<Value> {
        super::config_with_copies(&input(v), later).map(OrderedJsonValue::value)
    }

    fn copies(config: &Value, layout: &Value) -> Res<Copies> {
        Copies::of(&input(config), &input(layout))
    }

    use serde_json::json;

    #[test]
    fn copies_move_ids_and_ends_and_a_part_copy_holds_its_ids_alone() {
        let config = json!({
            "belts": [{"id": 1, "type": "turbo-transport-belt", "lanes": []}],
            "machines": [{"id": 1, "result_target": {"type": "chest", "id": 2}}],
            "chests": [{"id": 2}],
            "inserters": [{"source": {"type": "belt", "id": 1}, "sink": {"type": "machine", "id": 1}}, {"id": 7, "source": {"type": "machine", "id": 1}, "sink": {"type": "belt", "id": 1}}],
        });
        let later = [Holds::Whole, Holds::Part(vec!["inserter:7".into(), "machine:1".into()])];
        let all = with_copies(&config, &later).unwrap();
        let ids = |key: &str| all[key].as_array().unwrap().iter().map(|e| e["id"].clone()).collect::<Vec<_>>();
        assert_eq!(ids("belts"), vec![json!(1), json!(100001)]);
        assert_eq!(ids("machines"), vec![json!(1), json!(100001), json!(200001)]);
        assert_eq!(all["machines"][2]["result_target"], json!({"type": "chest", "id": 200002}));
        assert_eq!(ids("chests"), vec![json!(2), json!(100002)]);
        // the config's own inserter keeps no id; a copy's gets its place's, moved
        assert_eq!(ids("inserters"), vec![Value::Null, json!(7), json!(100001), json!(100007), json!(200007)]);
        assert_eq!(all["inserters"][4]["source"], json!({"type": "machine", "id": 200001}));
        assert!(with_copies(&json!({"belts": [{"id": 100000}], "machines": [], "inserters": []}), &later).is_err());
        assert_eq!(later_of(&json!({"later": ["whole", ["inserter:7"]]})).unwrap(), vec![Holds::Whole, Holds::Part(vec!["inserter:7".into()])]);
        // the codec's Set marker, as the corpus and the adapter write a part copy; any other object is refused
        assert_eq!(later_of(&json!({"later": [{"~set": ["machine:1", "inserter:7"]}]})).unwrap(), vec![Holds::Part(vec!["machine:1".into(), "inserter:7".into()])]);
        assert!(later_of(&json!({"later": [{"~map": []}]})).is_err());
        assert!(later_of(&json!({"later": [{"~set": [1]}]})).is_err());
    }

    /// A lane that ends 72.5 tiles after the middle of copy 1's pickup tile, which lies 1.5 tiles from the entry
    #[test]
    fn an_entrance_at_or_past_the_last_copys_reach_is_left_out() {
        let row: LaneRow = serde_json::from_value(json!({
            "belt_id": 1, "lane": 1, "copies": 9, "length_tiles": 74.0,
            "takers": (0..9).map(|copy| json!({"copy": copy, "inserter_id": "inserter:1", "edge_tiles": 2.0 + 9.0 * copy as f64, "length_tiles": 1.0})).collect::<Vec<_>>(),
        })).unwrap();
        let ends = |entrances: &[f64]| line_ends_of(&row, Some(entrances)).unwrap();
        assert_eq!(ends(&[-7.0, 1.0, 72.5]), Some(vec![2.5]));
        assert_eq!(ends(&[1.0, 73.0]), Some(vec![2.5]));
        assert_eq!(ends(&[72.5, 82.0]), None);
        assert_eq!(ends(&[1.0, 72.25]), Some(vec![2.5, 73.75]));
    }

    /// outside-supply.test.ts's cases in their shape
    #[test]
    fn outside_supply_is_each_inserter_from_a_chest_nothing_fills_onto_a_belt() {
        let onto_belt = |chest: u64| json!({"source": {"type": "chest", "id": chest}, "sink": {"type": "belt", "id": 1}});
        let row = vec![json!({"source": {"type": "belt", "id": 1}, "sink": {"type": "machine", "id": 1}}), json!({"source": {"type": "machine", "id": 1}, "sink": {"type": "belt", "id": 2}})];
        let infinity = |id: u64| json!({"type": "infinity-chest", "id": id});
        // fed: four infinity chests each onto the belt, then the row
        let mut fed: Vec<Value> = (1..=4).map(onto_belt).collect();
        fed.extend(row.clone());
        let config = json!({"chests": [infinity(1), infinity(2), infinity(3), infinity(4)], "machines": [{"id": 1}], "inserters": fed});
        assert_eq!(outside_supply_of(&config), vec![0, 1, 2, 3]);
        assert!(copies(&config, &json!({"rows": [], "copies": {"later": []}})).err().unwrap().contains("withoutOutsideSupply"));
        // bare: none
        assert!(outside_supply_of(&json!({"machines": [{"id": 1}], "inserters": row.clone()})).is_empty());
        // a buffer chest an inserter fills is part of the build
        let buffer = json!({"chests": [{"type": "buffer-chest", "id": 1}], "machines": [{"id": 1}], "inserters": [
            row[0], {"source": {"type": "machine", "id": 1}, "sink": {"type": "chest", "id": 1}}, onto_belt(1)]});
        assert!(outside_supply_of(&buffer).is_empty());
        // a buffer chest nothing fills, which also feeds a machine: not apart, so not outside supply
        let shared = json!({"chests": [{"type": "buffer-chest", "id": 1}], "machines": [{"id": 1}], "inserters": [
            onto_belt(1), {"source": {"type": "chest", "id": 1}, "sink": {"type": "machine", "id": 1}}]});
        assert!(outside_supply_of(&shared).is_empty());
        // an infinity chest that also feeds a machine: its inserter onto the belt is still outside supply
        let mixed = json!({"chests": [infinity(1)], "machines": [{"id": 1}], "inserters": [
            onto_belt(1), {"source": {"type": "chest", "id": 1}, "sink": {"type": "machine", "id": 1}}]});
        assert_eq!(outside_supply_of(&mixed), vec![0]);
        // a machine that places its results into the chest fills it
        let placed = json!({"chests": [infinity(1)], "machines": [{"id": 1, "result_target": {"type": "chest", "id": 1}}], "inserters": [onto_belt(1)]});
        assert!(outside_supply_of(&placed).is_empty());
        // enable windows of its own make an inserter part of the build; no other control does
        let controlled = |mode: &str| {
            let mut inserter = onto_belt(1);
            inserter["overrides"] = json!({"enable_control": {"mode": mode}});
            outside_supply_of(&json!({"chests": [infinity(1), infinity(2)], "machines": [{"id": 1}], "inserters": [inserter, onto_belt(2)]}))
        };
        assert_eq!(controlled("CLOCKED"), vec![1]);
        for mode in ["ALWAYS", "AUTO", "CONDITIONAL"] {
            assert_eq!(controlled(mode), vec![0, 1], "{mode}");
        }
    }

    /// The copies record's config is refused where it parts from the run's on what the run's world holds of it, or
    /// holds outside supply; the controls it lacks (`buildAsBuiltConfig` sets them on the run's) part nothing read
    #[test]
    fn a_copies_record_config_that_parts_from_the_run_on_what_its_world_holds_is_refused() {
        let run = json!({
            "belts": [{"id": 1, "type": "turbo-transport-belt", "lanes": []}],
            "setpoint": {"item": {"name": "a", "quality": "normal"}},
            "machines": [{"id": 1}],
            "inserters": [{"source": {"type": "belt", "id": 1}, "sink": {"type": "machine", "id": 1}, "overrides": {"enable_control": {"mode": "ALWAYS"}}}],
        });
        let layout = |config: Value| json!({"rows": [], "copies": {"later": []}, "config": config});
        let mut belts = run.clone();
        belts["belts"][0]["type"] = json!("fast-transport-belt");
        assert!(copies(&run, &layout(belts)).err().unwrap().contains("parts from the run's on belts"));
        let mut setpoint = run.clone();
        setpoint["setpoint"]["item"] = json!(crate::ItemRef::normal("b"));
        assert!(copies(&run, &layout(setpoint)).err().unwrap().contains("on setpoint"));
        let mut sink = run.clone();
        sink["inserters"][0]["sink"]["id"] = json!(2);
        assert!(copies(&run, &layout(sink)).err().unwrap().contains("the inserters' numbers and sinks"));
        // an id stated where the run's has the place's number is the same number
        let mut numbered = run.clone();
        numbered["inserters"][0]["id"] = json!(1);
        numbered["inserters"][0]["overrides"] = json!({});
        let parted = copies(&run, &layout(numbered)).err().unwrap_or_default();
        assert!(!parted.contains("parts from"), "{parted}");
        let mut supply = run.clone();
        supply["chests"] = json!([{"type": "infinity-chest", "id": 9}]);
        supply["inserters"] = json!([{"source": {"type": "chest", "id": 9}, "sink": {"type": "belt", "id": 1}}]);
        assert!(copies(&run, &layout(supply)).err().unwrap().contains("withoutOutsideSupply"));
    }
}
