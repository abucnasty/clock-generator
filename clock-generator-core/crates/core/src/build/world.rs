//! Assemble the initial world, ordered labels, controls and scheduler from the resolved build.
use super::controls::{always, control_of, WindowCycle};
use super::{Belt, Build, Inserter, NamedFilter, Res};
use crate::belts::{Arm, Belt as BeltState, Belts, Lane, Motion, Stock, Traffic};
use crate::config::{FactorioGameData, RadiusTable};
use crate::scheduling::{Member, Scheduling, Sleepers};
use crate::world::{Burner, ByProduct, Container, ContainerKind, Control, CraftNeed, Drop, InputView, InvKind, Inserter as InserterState, InserterPhase, Inventory, Machine as MachineState, MachineStatus, OutputView, Pickup, Slot, OwnSlot, SlotCell, SlotFilter, Target, World};
use crate::serialization::OrderedJsonValue;
use serde_json::Value;
use std::collections::BTreeSet;

/// `initializeMovingPickupPhases` (simulation-context.ts 92-110), on a built World before its first tick: each named
/// inserter's moving stock on each lane of its belt starts `phase x 8` (1/256 tile units) after the lane's own start
/// (`BeltSource::moving_start`, which the build gives it), modulo the 64 between two stacks. A fresh stock and the built one
/// differ at tick 0 in the phase alone, so the slot keeps its stock and only the phase is set. What the TypeScript asserts is
/// refused by name.
pub fn seed_moving_phases(world: &mut World, labels: &Labels, phases: &[(String, Vec<f64>)]) -> Res<()> {
    if world.tick != 0 {
        return Err("pickup phases after the first tick".into());
    }
    for (id, lane_phases) in phases {
        let k = labels.inserters.iter().position(|(i, _)| i == id).ok_or(format!("pickup phases for an unknown {id}"))?;
        let Pickup::Belt { stocks, .. } = &world.inserters[k].pickup else {
            return Err(format!("pickup phases for {id}, whose source is not a belt"));
        };
        if lane_phases.len() < stocks.len() || !lane_phases.iter().all(|p| p.fract() == 0.0 && (0.0..8.0).contains(p)) {
            return Err(format!("pickup phases {lane_phases:?} for {id}: not a whole number from 0 through 7 a lane"));
        }
        if !stocks.iter().all(|&s| matches!(world.belts.stocks[s], Stock::Moving { .. })) {
            return Err(format!("pickup phases for {id}, a lane of which is a dead end"));
        }
        for (lane, &s) in stocks.clone().iter().enumerate() {
            if let Stock::Moving { phase, .. } = &mut world.belts.stocks[s] {
                *phase = (*phase + lane_phases[lane] * 8.0) % 64.0;
            }
        }
    }
    Ok(())
}

/// What the description holds that the World never reads: ids, numbers, the containers' item filters, channel names
#[derive(Debug, Clone, Default)]
pub struct Labels {
    pub containers: Vec<(String, Vec<usize>)>,
    pub machines: Vec<String>,
    /// Each machine's recipe name
    pub recipes: Vec<String>,
    pub belts: Vec<String>,
    pub inserters: Vec<(String, u64)>,
    pub channels: Vec<String>,
    /// Each drill's id, in the World's order
    pub drills: Vec<String>,
    /// The output belt's lines by their TypeScript names, in the run's order (build/output_belt.rs), where one is in
    pub output_belt_lines: Vec<String>,
}

/// `withTakersInOrderOf`: the update list `list` (indices into `inserters`) with the takers of each machine, grouped in the
/// order of the list, put among their places in the rank `ordered` gives them; every other inserter where it is
fn takers_in_order_of(inserters: &[Inserter], list: &[usize], ordered: &[usize]) -> Vec<usize> {
    let rank = |k: usize| ordered.iter().position(|&o| o == k).expect("every inserter ranked");
    let mut sources: Vec<u64> = Vec::new();
    for &k in list {
        if inserters[k].source.0 == "machine" && !sources.contains(&inserters[k].source.1) {
            sources.push(inserters[k].source.1);
        }
    }
    let mut result = list.to_vec();
    for m in sources {
        let places: Vec<usize> = (0..list.len()).filter(|&p| inserters[list[p]].source == ("machine".into(), m)).collect();
        let mut members: Vec<usize> = places.iter().map(|&p| list[p]).collect();
        members.sort_by_key(|&k| rank(k));
        for (place, member) in places.into_iter().zip(members) {
            result[place] = member;
        }
    }
    result
}

/// `seeded` (competing-takers.ts 56-65): mulberry32, numbers in [0, 1); u32 wrapping arithmetic is the TypeScript's
/// `>>> 0`, `Math.imul` and int32 `^=` bit for bit, and the division by 2^32 is exact
fn mulberry32(seed: u32) -> impl FnMut() -> f64 {
    let mut state = seed;
    move || {
        state = state.wrapping_add(0x6D2B_79F5);
        let mut t = state;
        t = (t ^ (t >> 15)).wrapping_mul(t | 1);
        t ^= t.wrapping_add((t ^ (t >> 7)).wrapping_mul(t | 61));
        f64::from(t ^ (t >> 14)) / 4_294_967_296.0
    }
}

/// The World's inserter order (`inserterUpdateOrder`): the context's list, with the takers of one machine ranked among
/// their places (`rankedMembers`: by number, or by a draw for a top-level seed; highest first for "descending" and a
/// rotation, which then turns the group; lowest first for the others; a group already in rank is left as it is); then
/// (`orderWith`) a topological order where every taker stays ahead of the inserters that feed its machine and each group
/// keeps its rank, the earliest place first among those whose turn has come
fn inserter_update_order(list: &[Inserter], order: &TakerOrder) -> Vec<usize> {
    let mut groups: Vec<(Vec<usize>, Vec<usize>)> = Vec::new();
    let mut sources: Vec<u64> = Vec::new();
    for a in list.iter().filter(|a| a.source.0 == "machine") {
        if !sources.contains(&a.source.1) {
            sources.push(a.source.1);
        }
    }
    let mut draw = match order {
        TakerOrder::Single(Single::Seed(seed)) => Some(mulberry32(*seed)),
        _ => None,
    };
    for m in sources {
        let places: Vec<usize> = (0..list.len()).filter(|&k| list[k].source == ("machine".into(), m)).collect();
        if places.len() < 2 {
            continue;
        }
        // the draws are made before the skip, one a member in the list's order
        let key: Vec<f64> = places.iter().map(|&k| draw.as_mut().map_or(list[k].number as f64, |d| d())).collect();
        let local = order.of_machine(m);
        let sign = if matches!(local, Single::Descending | Single::Rotation(_)) { -1.0 } else { 1.0 };
        let mut ranked: Vec<usize> = (0..places.len()).collect();
        // a stable sort on the sign times the difference of the keys, as Array.prototype.sort with that comparator
        ranked.sort_by(|&a, &b| (sign * (key[a] - key[b])).partial_cmp(&0.0).expect("a key that is a number"));
        let mut ranked: Vec<usize> = ranked.into_iter().map(|i| places[i]).collect();
        if let Single::Rotation(r) = local {
            let by = (r % ranked.len() as u64) as usize;
            ranked.rotate_left(by);
        }
        if ranked != places {
            groups.push((places, ranked));
        }
    }
    if groups.is_empty() {
        return (0..list.len()).collect();
    }
    let mut placed: Vec<usize> = (0..list.len()).collect();
    for (places, ranked) in &groups {
        for (place, member) in places.iter().zip(ranked) {
            placed[*place] = *member;
        }
    }
    let place_of = |member: usize| placed.iter().position(|&p| p == member).expect("placed");
    let mut after: Vec<Vec<usize>> = vec![vec![]; list.len()];
    let mut waiting_for = vec![0usize; list.len()];
    let mut edge = |first: usize, then: usize| {
        after[first].push(then);
        waiting_for[then] += 1;
    };
    for (before, taker) in list.iter().enumerate() {
        if taker.source.0 != "machine" {
            continue;
        }
        for (later, feeder) in list.iter().enumerate() {
            if later > before && feeder.sink.0 == "machine" && feeder.sink.1 == taker.source.1 {
                edge(place_of(before), place_of(later));
            }
        }
    }
    for (_, ranked) in &groups {
        for w in ranked.windows(2) {
            edge(place_of(w[0]), place_of(w[1]));
        }
    }
    let mut done = vec![false; list.len()];
    let mut order = Vec::new();
    while order.len() < list.len() {
        let next = (0..list.len()).find(|&p| !done[p] && waiting_for[p] == 0).or_else(|| (0..list.len()).find(|&p| !done[p])).expect("one left");
        done[next] = true;
        order.push(placed[next]);
        for &then in &after[next] {
            waiting_for[then] -= 1;
        }
    }
    order
}

/// One lane's parts while the hands bind: its shared traffic, then each hand's own drop tile and reach, in binding order
struct LaneParts {
    shared: Traffic,
    front_end_position: Option<f64>,
    first_drop_units: Option<f64>,
    last_drop_position: f64,
    drops: Vec<(usize, Traffic)>,
    pickups: Vec<(usize, Stock, usize)>,
}

/// The World of the build: of `SimulationContext.fromConfig` after `World.of`, every inserter always enabled; with
/// `controlled`, of `coldControlledTrialBuild`, every inserter on its config's control (no build here has a recipe to kick
/// start or an output belt, the other two steps of its cold start)
pub fn world_of(build: &Build, data: &FactorioGameData, radius: &RadiusTable, controlled: bool) -> Res<(World, Labels)> {
    world_of_in(build, data, radius, controlled, TakerOrder::DESCENDING, &[])
}

/// One machine's taker order (`SingleTakerOrder`, simulation/competing-takers.ts 14)
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Single {
    Descending,
    Ascending,
    /// The descending order turned round by this many places in each group
    Rotation(u64),
    /// An order drawn from mulberry32 of this seed (`seed >>> 0`)
    Seed(u32),
}

/// In what order the takers of one machine are updated (`TakerOrder`, simulation/competing-takers.ts 14-15): one order
/// for every machine, or one by machine number (`source_orders`, descending where a machine is not named)
#[derive(Clone, PartialEq, Eq, Debug)]
pub enum TakerOrder {
    Single(Single),
    BySource(Vec<(u64, Single)>),
}

impl Default for TakerOrder {
    fn default() -> Self {
        TakerOrder::DESCENDING
    }
}

impl TakerOrder {
    pub const DESCENDING: TakerOrder = TakerOrder::Single(Single::Descending);

    /// The run option's value (`RunOptions.competing_takers_order`); absent is the default
    pub fn of(value: Option<&OrderedJsonValue>) -> Res<TakerOrder> {
        let Some(v) = value else { return Ok(TakerOrder::DESCENDING) };
        if let Some(by) = v.object().filter(|o| o.0.len() == 1).and_then(|o| o.get("source_orders")) {
            let by = by.object().ok_or_else(|| format!("the taker order {v}: source_orders not an object"))?;
            let mut list = Vec::new();
            for (id,single) in &by.0 {
                let n = id.strip_prefix("machine:").and_then(|n| n.parse::<u64>().ok())
                    .ok_or_else(|| format!("the taker order {v}: a source that is no machine id"))?;
                list.push((n, Self::single(&single.clone().value()).map_err(|why| format!("the taker order {v}: {why}"))?));
            }
            return Ok(TakerOrder::BySource(list));
        }
        Self::single(&v.clone().value()).map(TakerOrder::Single).map_err(|why| format!("the taker order {v}: {why}"))
    }

    fn single(v: &Value) -> Res<Single> {
        let whole = |x: Option<&Value>| x.and_then(Value::as_f64).filter(|x| x.fract() == 0.0 && x.abs() < 9_007_199_254_740_992.0);
        match (v.as_str(), v.as_object().filter(|o| o.len() == 1)) {
            (Some("descending"), _) => Ok(Single::Descending),
            (Some("ascending"), _) => Ok(Single::Ascending),
            (_, Some(o)) if o.contains_key("rotation") => {
                whole(o.get("rotation")).filter(|r| *r >= 0.0).map(|r| Single::Rotation(r as u64)).ok_or("a rotation that is not a whole number at or above 0".into())
            }
            // `seed >>> 0`: ToUint32, the whole number modulo 2^32
            (_, Some(o)) if o.contains_key("seed") => {
                whole(o.get("seed")).map(|s| Single::Seed((s as i64).rem_euclid(1 << 32) as u32)).ok_or("a seed that is not a whole number".into())
            }
            _ => Err("an order the core does not know".into()),
        }
    }

    /// The order of one machine's takers (`source_orders[id] ?? DEFAULT_TAKER_ORDER`)
    fn of_machine(&self, machine: u64) -> Single {
        match self {
            TakerOrder::Single(s) => *s,
            TakerOrder::BySource(list) => list.iter().find(|(m, _)| *m == machine).map_or(Single::Descending, |(_, s)| *s),
        }
    }
}

/// The World of the build with the takers of one machine in `order` (`SimulationContext.competing_takers_order`, set
/// before the first World): `World.of`'s inserter order and the update list's start follow it. `planner`: in a
/// controlled build, the control of each inserter whose override is AUTO (or none) as the run's planner factory makes
/// it (execution/run.rs `cold_planner_controls`), by inserter id; an AUTO inserter not in it is refused ("planning control")
pub fn world_of_in(build: &Build, data: &FactorioGameData, radius: &RadiusTable, controlled: bool, order: TakerOrder, planner: &[(String, Control)]) -> Res<(World, Labels)> {
    world_on_period(build, data, radius, controlled, order, planner, None, None)
}

pub(crate) fn world_on_period(build: &Build, data: &FactorioGameData, radius: &RadiusTable, controlled: bool, order: TakerOrder, planner: &[(String, Control)], exact: Option<crate::fraction::Fraction>, window_cycle: Option<WindowCycle>) -> Res<(World, Labels)> {
    let (belts, machines, chests, inserters) = (&build.belts, &build.machines, &build.chests, &build.inserters);
    let mut names: BTreeSet<&crate::ItemRef> = BTreeSet::new();
    for (_, c) in chests {
        names.extend(c.filters.iter().map(|(i, _)| i));
        // a slot chest's items (getItemFilters: its contents, its slots' filters and what is put in), as the exporter
        // lists them
        names.extend(c.gives());
    }
    for (_, m) in machines {
        names.extend(m.recipe.ingredients.iter().map(|(i, _)| i));
        names.extend(m.recipe.item_outputs().map(|o| &o.name));
    }
    for a in inserters {
        names.extend(&a.items);
    }
    // an empty lane holds no item, so it is not an item of the world and is never looked up in the game data
    for (_, b) in belts {
        names.extend(b.lanes.iter().filter_map(|l| l.item.as_ref()));
    }
    names.extend(build.drills.iter().map(|d| &d.item));
    if !names.iter().all(|n| n.name.is_ascii()) {
        return Err("an item name that is not ASCII (the exporter sorts by UTF-16 units)".into());
    }
    // The world indexes fuel by its item among the build's entities, including in part replays.
    for (id, m) in machines {
        if let Some(b) = m.burner.as_ref().filter(|b| !names.contains(&b.item)) {
            return Err(format!("Machine {id} ({}): missing input inserter for {}", m.recipe_ref.name, crate::export::item_label_in_error(data, &b.item)));
        }
    }
    let items: Vec<&crate::ItemRef> = names.into_iter().collect();
    let item = |n: &crate::ItemRef| items.iter().position(|i| *i == n).expect("every item listed");
    let chest_index = |n: u64| chests.iter().position(|(k, _)| *k == n).expect("a chest of the build");
    let machine_index = |n: u64| machines.iter().position(|(k, _)| *k == n).expect("a machine of the build");
    let belt_index = |n: u64| belts.iter().position(|(k, _)| *k == n).expect("a belt of the build");

    // InserterScheduling over the inserters by number, highest first; in another taker order each machine's takers go
    // among their places as the World's order ranks them (`withTakersInOrderOf`)
    let mut built: Vec<usize> = (0..inserters.len()).collect();
    built.sort_by(|&a, &b| inserters[b].number.cmp(&inserters[a].number));
    let world_inserter_order = inserter_update_order(inserters, &order);
    // `order === DEFAULT_TAKER_ORDER`: only the string "descending" keeps the built list as it is
    if order != TakerOrder::DESCENDING {
        built = takers_in_order_of(inserters, &built, &world_inserter_order);
    }
    // the channels are made in the update list's order, as InserterScheduling makes them (inserter-scheduling.ts 86-93):
    // the order the builds need to match the TypeScript's byte for byte (an earlier order named them in the
    // default list's order, to match a record whose layout came from a build in the default order)
    let channel_order = built.clone();

    // the belts' lanes as the hands bind them (bindHandPorts, in the context's order: the drop first, then the pickup)
    let speed_units = |b: &Belt| b.speed / 15.0 * 8.0;
    let mut shared_lanes = Vec::new();
    let mut producer_lanes = vec![None; belts.len()];
    for drill in &build.drills {
        if let Some((lane, _, end)) = drill.belt_drop {
            let bi = belt_index(drill.target.1);
            let belt = &belts[bi].1;
            let shared = shared_lanes.len();
            producer_lanes[bi] = Some((lane, end, shared));
            shared_lanes.push(crate::shared_lane::SharedLane::empty_from_producer(speed_units(belt), belt.lanes[lane].stack.items(), end));
        }
    }
    let mut parts: Vec<Vec<LaneParts>> = belts
        .iter()
        .map(|(_, b)| {
            let traffic = Traffic::new(speed_units(b));
            b.lanes.iter().map(|_| LaneParts {
                shared: traffic.clone(),
                front_end_position: None,
                first_drop_units: None,
                last_drop_position: f64::NEG_INFINITY,
                drops: vec![],
                pickups: vec![],
            }).collect()
        })
        .collect();
    let mut tracked: Vec<Vec<bool>> = belts.iter().map(|(_, b)| vec![false; b.lanes.len()]).collect();
    for (k, a) in inserters.iter().enumerate() {
        if a.sink.0 == "belt" {
            let bi = belt_index(a.sink.1);
            let b = &belts[bi].1;
            // spotTicks: Belt.ticksPerTile (480 / speed, a reduced fraction's quotient) times the spot's position
            let ticks_per_tile = 480.0 / b.speed;
            match a.drop_spot {
                Some(spot) => {
                    let lane = &mut parts[bi][spot.lane.map_or(0, |l| l as usize - 1)];
                    if let Some(end) = spot.front_end_position {
                        if lane.front_end_position.is_some_and(|previous| previous != end) {
                            return Err(format!("Lane {} of belt {} has conflicting front end positions", spot.lane.unwrap_or(1), a.sink.1));
                        }
                        lane.front_end_position = Some(end);
                    }
                    lane.last_drop_position = libm::fmaximum(lane.last_drop_position, spot.position);
                    let spot_ticks = ticks_per_tile * spot.position;
                    let units = (spot_ticks * lane.shared.speed).round();
                    lane.first_drop_units = Some(lane.first_drop_units.map_or(units, |first| first.min(units)));
                    lane.shared.register_spot(spot_ticks);
                }
                None => {
                    for lane in parts[bi].iter_mut() {
                        let mut own = Traffic::new(speed_units(b));
                        own.register_spot(ticks_per_tile * 0.5);
                        lane.drops.push((k, own));
                    }
                }
            }
        }
        if let Some(src) = &a.belt_source {
            let bi = belt_index(a.source.1);
            let b = &belts[bi].1;
            for (li, lane) in b.lanes.iter().enumerate() {
                let length = src.lane_length(li) * 256.0;
                let speed = speed_units(b);
                let dead_end = lane.dead_end.ok_or(format!("{}: a pickup lane of belt:{} whose end the config does not state (lane roles)", a.id, a.source.1))?;
                let (stock, cap) = if let Some((producer_lane, end, shared)) = producer_lanes[bi] {
                    if li == producer_lane {
                        (Stock::Reach { lane: shared, edge: end * 256.0, length, last_take_tick: f64::NEG_INFINITY }, 0)
                    } else {
                        (Stock::Fed { stacks: vec![], speed, length, dead_end, tick: 0, seeded_at: 0, last_take_tick: f64::NEG_INFINITY }, 0)
                    }
                } else if src.lane_ended[li] {
                    // the lane ends before this pickup: it never brings an item here
                    (Stock::Fed { stacks: vec![], speed, length, dead_end, tick: 0, seeded_at: 0, last_take_tick: f64::NEG_INFINITY }, 0)
                } else if dead_end {
                    let n = (length / 64.0).ceil() as usize + 1;
                    let stock = (0..n).map(|i| (i as f64 * 64.0, lane.stack.items())).collect();
                    (Stock::Backpressure { stock, speed, length, stack_size: lane.stack.items(), head_offset: 0.0, tick: 0, last_take_tick: f64::NEG_INFINITY }, n)
                } else {
                    let cap = (length / 64.0).ceil() as usize + 2;
                    (Stock::Moving { remaining: vec![], speed, length, stack_size: lane.stack.items(), phase: src.moving_start(li), last_take_tick: f64::NEG_INFINITY }, cap)
                };
                parts[bi][li].pickups.push((k, stock, cap));
            }
            // useNotificationScheduling: the lanes' motion only at a straight side pickup
            if src.layout == "side-straight" {
                tracked[bi].iter_mut().for_each(|t| *t = true);
            }
        }
    }
    // the flat lists of the exporter: every lane of every belt; per lane its shared traffic, then its own drop tiles;
    // per lane its pickup stocks
    let (mut lanes, mut traffics, mut stocks, mut stock_caps) = (Vec::new(), Vec::new(), Vec::new(), Vec::new());
    let mut belt_states = Vec::new();
    let mut drop_traffic: Vec<Vec<(usize, usize)>> = vec![vec![]; inserters.len()];
    let mut pickup_stock: Vec<Vec<usize>> = vec![vec![]; inserters.len()];
    let mut shared_of = Vec::new();
    let mut traffic_cap = 32;
    for (bi, ((_, b), lane_parts)) in belts.iter().zip(parts).enumerate() {
        let mut inventory = Inventory { records: vec![], constant: true, writes: 0 };
        let mut lane_indices = Vec::new();
        for (li, (lane, mut p)) in b.lanes.iter().zip(lane_parts).enumerate() {
            if let Some((_, end, _)) = producer_lanes[bi] {
                p.front_end_position = Some(end);
            }
            // BeltInventoryState.fromBelt: the lane stack times 4 a lane, added up by item in the order first written; an
            // empty lane adds nothing
            let it = lane.item.as_ref().map(item);
            if let Some(it) = it {
                match inventory.records.iter_mut().find(|(i, _)| *i == it) {
                    Some(r) => r.1 += lane.stack.items() * 4.0,
                    None => inventory.records.push((it, lane.stack.items() * 4.0)),
                }
            }
            let shared = traffics.len();
            if let Some(end) = p.front_end_position {
                let end_units = (end * 256.0).round();
                if !end_units.is_finite() {
                    return Err(format!("The end position of lane {} of belt {} is out of range", li + 1, belts[bi].0));
                }
                if p.last_drop_position > end {
                    return Err(format!("A drop is beyond the end of lane {} of belt {}", li + 1, belts[bi].0));
                }
                p.shared.end_units = Some(end_units);
                if let Some(first) = p.first_drop_units {
                    // Traffic::landing_at keeps stacks within a strict quarter tile of a drop.
                    let span = (end_units - first) + 64.0;
                    let capacity = crate::world::belts::most_stacks(span, p.shared.speed);
                    if capacity == usize::MAX {
                        return Err(format!("The traffic record of lane {} of belt {} is too wide", li + 1, belts[bi].0));
                    }
                    traffic_cap = traffic_cap.max(capacity);
                }
            }
            traffics.push(p.shared);
            shared_of.push(shared);
            for (k, t) in p.drops {
                drop_traffic[k].push((lanes.len(), traffics.len()));
                traffics.push(t);
            }
            for (k, s, cap) in p.pickups {
                pickup_stock[k].push(stocks.len());
                stocks.push(s);
                stock_caps.push(cap);
            }
            lane_indices.push(lanes.len());
            lanes.push(Lane {
                item: it,
                stack_size: lane.stack.items(),
                shared,
                motion: Motion { tracked: tracked[bi][li], speed: speed_units(b), gap: 0.0, moving: false, at: 0 },
            });
        }
        belt_states.push(BeltState { inventory, withheld: vec![false; items.len()], refused: vec![false; items.len()], lanes: lane_indices });
    }
    let traffic_slots = traffic_cap.checked_add(3).and_then(|width| width.checked_mul(traffics.len()));
    if !traffic_slots.is_some_and(|slots| slots <= isize::MAX as usize / size_of::<f64>()) {
        return Err("The traffic record is too wide".into());
    }

    let mut channels: Vec<String> = Vec::new();
    let mut channel = |name: String| -> usize {
        if let Some(k) = channels.iter().position(|c| *c == name) {
            return k;
        }
        channels.push(name);
        channels.len() - 1
    };
    let mut members = Vec::new();
    let keeps_sleepers = |c: &super::Chest| c.buffer.is_some() || c.slots.is_some();
    let chest_at = |e: &(String, u64)| (!matches!(e.0.as_str(), "machine" | "belt")).then(|| &chests[chest_index(e.1)].1);
    let source_name = |e: &(String, u64)| chest_at(e).map_or_else(|| format!("{}:{}:output", e.0, e.1), super::Chest::items_channel);
    let sink_name = |e: &(String, u64)| chest_at(e).map_or_else(|| format!("{}:{}:input", e.0, e.1), super::Chest::room_channel);
    for &k in &channel_order {
        channel(source_name(&inserters[k].source));
        channel(sink_name(&inserters[k].sink));
    }
    for &k in &built {
        let a = &inserters[k];
        let source_channel = channel(source_name(&a.source));
        let sink_channel = channel(sink_name(&a.sink));
        let machine_source = (a.source.0 == "machine").then_some(source_channel);
        // requiresReadinessPolling: a belt drop always; a machine drop where an item has no slot (the fuel has one)
        let polling_sink = match a.sink.0.as_str() {
            "belt" => true,
            "machine" => {
                let m = &machines[machine_index(a.sink.1)].1;
                a.items.iter().any(|i| !m.recipe.ingredients.iter().any(|(n, _)| n == i) && m.burner.as_ref().is_none_or(|b| b.item != *i))
            }
            _ => false,
        };
        let machine_sink = (a.sink.0 == "machine" && !polling_sink).then_some(sink_channel);
        // A container has wake lists too, unless its stock never changes (an infinity chest). In the game's captures a
        // chest's list did not wake an inserter that waits for more items (docs/wake-ups.md), so a hand that sleeps for
        // both does not name a container it drops into
        let sleeps_at = |e: &(String, u64)| chest_at(e).is_some_and(keeps_sleepers);
        let (container_source, container_sink) = (sleeps_at(&a.source), sleeps_at(&a.sink));
        let source_list = machine_source.or(container_source.then_some(source_channel));
        let sink_list = machine_sink.or(container_sink.then_some(sink_channel));
        let mut member = Member::new(
            k,
            machine_source,
            machine_sink,
            polling_sink,
            source_list.into_iter().collect(),
            (!container_sink).then_some(sink_channel).into_iter().chain(source_list).collect(),
            sink_list.into_iter().collect(),
        );
        (member.container_source, member.container_sink) = (container_source, container_sink);
        members.push(member);
    }
    // A drill waits for room in a container's list too, also where no inserter fills the container
    for d in &build.drills {
        if let Some(chest) = chest_at(&d.target).filter(|c| keeps_sleepers(c)) {
            channel(chest.room_channel());
        }
    }
    let subscribers = |name: String| -> Vec<usize> { channels.iter().position(|c| *c == name).into_iter().collect() };

    // SlotStorage.forChest: every slot empty with its filter, each item it gives at 0 (getItemFilters' order); the stack
    // of every item of the build
    let stack_sizes = items.iter().map(|i| {
        SlotCell::stack_size(data.stack_size(i)?).ok_or_else(|| format!("physical slot stack size for {} must be a positive u32", crate::export::item_label_in_error(data, i)))
    }).collect::<Res<Vec<_>>>();
    let slot_filter = |f: &NamedFilter| match f {
        NamedFilter::Free => SlotFilter::Free,
        NamedFilter::Only(name) => SlotFilter::Only(item(name)),
        NamedFilter::Blocked => SlotFilter::Blocked,
    };
    let containers: Vec<Container> = chests
        .iter()
        .map(|(_, c)| match (&c.buffer, &c.slots) {
            (Some((i, capacity)), _) => Ok(Container {
                kind: ContainerKind::Single { item: item(i), capacity: *capacity },
                inventory: Inventory { records: vec![(item(i), 0.0)], constant: false, writes: 0 },
                withheld: vec![],
                refused: vec![],
            }),
            // WeightStorage.forChest: no slot, each item it gives at 0; the weights read here only (a build without a
            // silo reads none)
            (_, Some(s)) if s.silo.is_some() => {
                let lift_weight = s.silo.as_ref().expect("a rocket silo").lift_weight;
                let stack_sizes = stack_sizes.clone()?;
                let weights: Vec<Option<f64>> =
                    items.iter().map(|i| data.weight(i).map(|w| (w * 65536.0).round())).collect();
                let lift = (lift_weight * 65536.0).round();
                let gives: Vec<usize> = s.item_filters().into_iter().map(item).collect();
                let slot_cap = crate::silo::WeightSlots::slot_cap_of(lift, &gives, &weights, &stack_sizes);
                Ok(Container {
                    kind: ContainerKind::Weight(crate::silo::WeightSlots {
                        slots: vec![],
                        stack_sizes,
                        weights,
                        lift,
                        used: 0.0,
                        put_in: s.put_in.iter().map(|i| item(i)).collect(),
                        gives,
                        slot_cap,
                    }),
                    inventory: Inventory { records: s.item_filters().into_iter().map(|i| (item(i), 0.0)).collect(), constant: false, writes: 0 },
                    withheld: vec![],
                    refused: vec![],
                })
            }
            // placeInSlot for each of the contents: its slot holds it, the item's total counts it (the contents' items
            // lead getItemFilters, so the records keep its order)
            (_, Some(s)) => {
                let mut slots: Vec<SlotCell> = s.filters.iter().map(|f| SlotCell { filter: slot_filter(f), item: None, count: 0 }).collect();
                let mut records: Vec<(usize, f64)> = s.item_filters().into_iter().map(|i| (item(i), 0.0)).collect();
                for (slot, name, count) in &s.contents {
                    let i = item(name);
                    slots[slot - 1].item = Some(i);
                    slots[slot - 1].count = *count;
                    records.iter_mut().find(|r| r.0 == i).expect("a content's item among the items it gives").1 += f64::from(*count);
                }
                Ok(Container {
                    kind: ContainerKind::Slots {
                        slots,
                        stack_sizes: stack_sizes.clone()?,
                        put_in: s.put_in.iter().map(|i| item(i)).collect(),
                        gives: s.item_filters().into_iter().map(item).collect(),
                        own: s.own.iter().map(|takes| OwnSlot {
                            cell: SlotCell { filter: SlotFilter::Free, item: None, count: 0 },
                            takes: takes.iter().map(|i| item(i)).collect(),
                        }).collect(),
                    },
                    inventory: Inventory { records, constant: false, writes: 0 },
                    withheld: vec![],
                    refused: vec![],
                })
            }
            _ => Ok(Container {
                kind: ContainerKind::Constant,
                inventory: Inventory { records: c.filters.iter().map(|(i, n)| (item(i), *n)).collect(), constant: true, writes: 0 },
                withheld: vec![],
                refused: vec![],
            }),
        })
        .collect::<Res<Vec<_>>>()?;

    let mut machine_states = Vec::new();
    for (_, m) in machines {
        let r = &m.recipe;
        let main = r.main();
        let out = main.stack.map(|_| item(&main.name));
        let mut inventory: Vec<(usize, f64)> = r.ingredients.iter().map(|(i, _)| (item(i), 0.0)).collect();
        for o in r.item_outputs() {
            if !inventory.iter().any(|(i, _)| *i == item(&o.name)) {
                inventory.push((item(&o.name), 0.0));
            }
        }
        let place = |records: &[(usize, f64)], it: usize| records.iter().position(|&(i, _)| i == it).unwrap_or(0);
        // Yield: the carry slots, the main product's then each new by-product name's
        let mut carry_names: Vec<&crate::ItemRef> = vec![&main.name];
        let by_products: Vec<ByProduct> = r.outputs[1..]
            .iter()
            .zip(&m.by_product_amounts)
            .map(|(o, &(amount_per_craft, amount_per_bonus))| {
                let slot = carry_names.iter().position(|n| *n == &o.name).unwrap_or_else(|| {
                    carry_names.push(&o.name);
                    carry_names.len() - 1
                });
                ByProduct {
                    item: item(&o.name),
                    max_stack_size: o.stack.expect("an item by-product"),
                    full_amount: o.amount + if o.extra > 0.0 { 1.0 } else { 0.0 },
                    amount_per_craft,
                    amount_per_bonus,
                    carry_slot: slot,
                    near: place(&inventory, item(&o.name)),
                }
            })
            .collect();
        // CraftingMachineArchetype.create: into a machine through its placement port, each result up to the target
        // ingredient's stop (directMachineStop: the larger of its stack and its insertion limit, + 64)
        let target = match m.target {
            // into a container's storage, as far as it has room (its item support was checked in the build)
            None => m.chest_target.map(|t| Target::Container { container: chest_index(t), trunk_only: true }),
            Some(t) => {
                let ti = machines.iter().position(|(k, _)| *k == t).ok_or(format!("{}: a result target machine:{t} not in the build", m.id))?;
                let tm = &machines[ti].1;
                if !tm.self_ingredients.is_empty() || tm.burner.is_some() {
                    return Err(format!("{}: a placer into a machine with a self ingredient or a fuel slot (its placement port is not ported for them)", m.id));
                }
                let inputs = r
                    .outputs
                    .iter()
                    .map(|o| {
                        let k = tm.recipe.ingredients.iter().position(|(n, _)| *n == o.name)?;
                        Some((InvKind::Inventory, data.stack_size(&o.name).ok()?.max(tm.limits[k]) + 64.0))
                    })
                    .collect();
                Some(Target::Machine { machine: ti, inputs })
            }
        };
        let expected_is_amount = main.expected == main.amount;
        {
            let is_self = |i: &crate::ItemRef| m.self_ingredients.iter().any(|s| s == i);
            let kind = |i: &crate::ItemRef| if is_self(i) { InvKind::SelfIngredients } else { InvKind::Inventory };
            let needs = r.ingredients.iter().map(|(i, a)| CraftNeed { inventory: kind(i), item: item(i), required: *a }).collect::<Vec<_>>();
            // forMachine: the fuel slot holds the fuel at 0; the self inventory each looping ingredient at its limit
            let fuel_inventory = Inventory { records: m.burner.iter().map(|b| (item(&b.item), 0.0)).collect(), constant: false, writes: 0 };
            let self_records = m
                .looping
                .iter()
                .map(|n| Ok((item(n), m.limits[r.ingredients.iter().position(|(i, _)| i == n).ok_or("a looping ingredient that is no ingredient")?])))
                .collect::<Res<Vec<_>>>()?;
            let burner = m.burner.as_ref().map(|b| Burner {
                energy_remaining_j: 0.0,
                energy_buffer_j: 0.0,
                fuel_taken: 0.0,
                fuel_put_in: 0.0,
                fuel_item: item(&b.item),
                fuel_value_j: b.fuel_value_j,
                energy_per_tick: b.energy_per_tick_j,
                buffer_ticks: 16.0 / 15.0,
                fuel_limit: b.slot_limit,
            });
            // Ingress: a slot each ingredient (fuel and ingredient where the fuel is one), then the fuel's own slot
            let fuel_item = m.burner.as_ref().map(|b| &b.item);
            let mut slots: Vec<Slot> = r.ingredients.iter().enumerate().map(|(k, (i, _))| if Some(i) == fuel_item { Slot::FuelAndIngredient(k) } else { Slot::Ingredient(k) }).collect();
            let mut slot_of: Vec<(usize, usize)> = r.ingredients.iter().enumerate().map(|(k, (i, _))| (item(i), k)).collect();
            if let Some(f) = fuel_item {
                if !r.ingredients.iter().any(|(i, _)| i == f) {
                    slot_of.push((item(f), slots.len()));
                    slots.push(Slot::Fuel);
                }
            }
            let near: Vec<usize> = r.ingredients.iter().map(|(i, _)| place(if is_self(i) { &self_records } else { &inventory }, item(i))).collect();
            let output_near = out.map_or(0, |out| place(&inventory, out));
            // Ingress: each output at its own block. A recycler's inserters stop with it, at the first count at which a result's
            // full amount goes over its stack (tests/game/mechanics/recycler-stop/); an amount above the stack asks for none
            let output_views = r
                .outputs
                .iter()
                .zip(std::iter::once(&m.blocked_at).chain(&m.by_products_blocked_at))
                .filter_map(|(o, &blocked_at)| {
                    let (stack, item) = (o.stack?, item(&o.name));
                    let full_amount = o.amount + if o.extra > 0.0 { 1.0 } else { 0.0 };
                    let blocked_at = if m.places_results { (stack - full_amount + 1.0).max(1.0) } else { blocked_at };
                    Some(OutputView { item, blocked_at, near: place(&inventory, item) })
                })
                .collect();
            machine_states.push(MachineState {
                bonus_margin: None,
                inventory: Inventory { records: inventory, constant: false, writes: 0 },
                fuel_inventory,
                self_inventory: Inventory { records: self_records, constant: false, writes: 0 },
                seconds: 0.0,
                craft_count: 0,
                crafts_emptied: 0,
                crafts_started: 0,
                total_crafted: 0.0,
                status: MachineStatus::ItemIngredientShortage,
                recipe_seconds: r.energy_required,
                crafting_speed: m.crafting_speed,
                powered_share: 1.0,
                burner,
                craft_takes: needs.clone(),
                craft_needs: needs,
                craft_held: false,
                pending_output: 0.0,
                products_finished: 0,
                bonus_progress: 0.0,
                carry: vec![-1.0; carry_names.len()],
                output_item: out,
                output_near,
                output_amount: main.amount + if main.extra > 0.0 { 1.0 } else { 0.0 },
                output_stack_size: main.stack.unwrap_or_default(),
                amount_per_bonus: (if expected_is_amount { main.amount } else { main.expected }) - main.ignored,
                bonus_per_craft: if m.productivity == 0.0 { 0.0 } else { m.productivity / 100.0 },
                ingredients_blocked_at: m.blocked_at,
                output_by_chance: if expected_is_amount { None } else { Some(main.expected) },
                places_results: m.places_results,
                discards_overflow: r.discards_overflow,
                results: r.item_outputs().map(|o| (item(&o.name), o.stack.unwrap())).collect(),
                by_products,
                casting_input: None,
                fluid_byproduct: r.fluid_byproduct.as_ref().map(|o| crate::world::FluidByproduct {
                    normal: o.amount, bonus: o.amount - o.ignored, produced: 0.0,
                }),
                inputs: r.ingredients.iter().zip(&m.limits).zip(near).map(|(((i, _), l), near)| InputView { item: item(i), limit: *l, self_kept: is_self(i), near }).collect(),
                output_views,
                slots,
                slot_of,
                self_ingredients: m.self_ingredients.iter().map(|n| item(n)).collect(),
                output_blocked_after_last_tick: false,
                finished_craft_in_last_tick: false,
                started_craft_in_last_tick: false,
                window_opening_take_decider: None,
                crafts_seen: 0,
                starts_seen: 0,
                results_placed: 0.0,
                // Placement.placeInto: a placer counts its own output with no target or a machine target
                counts_own_output: m.places_results && m.chest_target.is_none(),
                target,
                input_subscribers: subscribers(format!("{}:input", m.id)),
                output_subscribers: subscribers(format!("{}:output", m.id)),
            });
        }
    }

    let mut inserter_states = Vec::new();
    for (k, a) in inserters.iter().enumerate() {
        let lets = |i: &crate::ItemRef| a.items.is_empty() || a.items.iter().any(|x| x == i);
        let mut arm = None;
        let turning = a.turning.map(|t| crate::world::belts::TurningArm::new(t.turn, t.extension, t.reach, t.drop, t.rest));
        let pickup = match a.source.0.as_str() {
            "machine" => {
                let mi = machine_index(a.source.1);
                let m = &machines[mi].1;
                Pickup::Machine { machine: mi, offered: m.recipe.outputs.iter().map(|o| &o.name).filter(|i| lets(i)).map(item).collect() }
            }
            "belt" => {
                let src = a.belt_source.as_ref().expect("a belt source");
                let bi = belt_index(a.source.1);
                let b = &belts[bi].1;
                let sink_is_chest = a.sink.0 == "chest" && {
                    let chest = &chests[chest_index(a.sink.1)].1;
                    let silo = chest.slots.as_ref().and_then(|slots| slots.silo.as_ref());
                    if let Some(silo) = silo.filter(|_| !a.items.is_empty()) {
                        let recorded = a.kind.0 == "stack-inserter" && a.kind.1 == "legendary"
                            && src.layout == "side-straight" && b.speed == 60.0 && a.stack_size == 16.0
                            && a.hands.iter().all(|&hand| hand == 16.0)
                            && b.lanes.iter().filter(|lane| lane.item.as_ref().is_some_and(|item| !silo.input_items.contains(item))).count() == 1
                            && b.lanes.iter().filter(|lane| lane.item.as_ref().is_some_and(|item| a.items.contains(item)))
                                .all(|lane| lane.stack.items() == 4.0 && lane.judged_end == Some(true));
                        if !recorded {
                            return Err(format!("{}: This belt pickup into rocket cargo is not supported.", a.id));
                        }
                    }
                    // A belt carrying nothing this slot container accepts has no item to pick up.
                    silo.is_some() || chest.buffer.is_some() || (chest.slots.is_some() && a.items.is_empty())
                };
                if a.sink.0 != "machine" && !sink_is_chest {
                    return Err(format!("{}: a belt pickup into neither a machine nor a buffer chest", a.id));
                }
                let pickup_radius = if let Some(turning) = &a.turning {
                    match &src.physical_lines {
                        Some(lines) => crate::belts::PickupRadius::mapped_bend(&src.layout, lines.clone(), turning.reach),
                        None => crate::belts::PickupRadius::of_layout(&src.layout, src.near_lane.unwrap_or(1), turning.reach)?,
                    }
                } else {
                    let extension = a.arm_extension.expect("a belt pickup without a turning arm has the calibrated one");
                    arm = Some(Arm { extension, radius: None, last_move_tick: f64::NEG_INFINITY, lock: None });
                    let lengths = (0..b.lanes.len()).map(|lane| src.lane_length(lane) * 256.0);
                    radius.pickup(&src.layout, src.near_lane.unwrap_or(1), lengths)?
                };
                // the legendary stack inserter whose near lane the config leaves out goes for its items in their own order
                let first_lane = src.near_lane.map(|near| usize::from(near) - 1).or_else(|| {
                    let first = a.items.first().filter(|_| a.kind.0 == "stack-inserter" && a.kind.1 == "legendary")?;
                    b.lanes.iter().position(|lane| lane.item.as_ref() == Some(first))
                });
                Pickup::Belt {
                    belt: bi,
                    stocks: pickup_stock[k].clone(),
                    lane_order: if first_lane == Some(1) { vec![1, 0] } else { vec![0, 1] },
                    radius: pickup_radius,
                    side_straight: src.layout == "side-straight",
                    sink_is_chest,
                }
            }
            _ => {
                let ci = chest_index(a.source.1);
                let c = &chests[ci].1;
                let mut pick_order: Vec<usize> = (0..a.items.len()).collect();
                if pick_order.len() >= 2 {
                    let ranks = a.items.iter().map(|i| data.rank(i)).collect::<Res<Vec<_>>>()?;
                    pick_order.sort_by(|&x, &y| ranks[y].cmp(&ranks[x]));
                }
                // a slot chest's is a mixed pickup (hand-ports.ts 69-70)
                Pickup::Container { container: ci, offered: c.gives().into_iter().filter(|i| lets(i)).map(item).collect(), pick_order, mixed: c.slots.is_some() }
            }
        };
        let drop = match a.sink.0.as_str() {
            "machine" => {
                let mi = machine_index(a.sink.1);
                let m = &machines[mi].1;
                // Ingress.slotOf: an ingredient's slot, else the fuel's own slot after the ingredients, else -1
                let slot = |i: &crate::ItemRef| match m.recipe.ingredients.iter().position(|(n, _)| n == i) {
                    Some(k) => k as isize,
                    None if m.burner.as_ref().is_some_and(|b| b.item == *i) => m.recipe.ingredients.len() as isize,
                    None => -1,
                };
                Drop::Machine { machine: mi, slots: a.items.iter().map(slot).collect() }
            }
            "belt" => {
                let bi = belt_index(a.sink.1);
                let ticks_per_tile = 480.0 / belts[bi].1.speed;
                match a.drop_spot {
                    Some(spot) => {
                        let lane = belt_states[bi].lanes[spot.lane.map_or(0, |l| l as usize - 1)];
                        Drop::Belt { belt: bi, lanes: vec![lane], traffics: vec![shared_of[lane]], spot_ticks: ticks_per_tile * spot.position, at_spot: true, max_stack: a.max_belt_stack }
                    }
                    None => Drop::Belt {
                        belt: bi,
                        lanes: drop_traffic[k].iter().map(|(l, _)| *l).collect(),
                        traffics: drop_traffic[k].iter().map(|(_, t)| *t).collect(),
                        spot_ticks: ticks_per_tile * 0.5,
                        at_spot: false,
                        max_stack: a.max_belt_stack,
                    },
                }
            }
            _ => Drop::Container { container: chest_index(a.sink.1) },
        };
        let hand_of = |name: &crate::ItemRef| a.items.iter().position(|i| i == name).map_or(a.stack_size, |k| a.hands[k]);
        inserter_states.push(InserterState {
            index: k,
            held: None,
            items_picked_up: 0.0,
            items_dropped: 0.0,
            output_item: None,
            dropped_by_item: Vec::new(),
            status: InserterPhase::Idle,
            waits_for_sink: false,
            enabled: true,
            inventory: Inventory { records: vec![], constant: false, writes: 0 },
            phase: InserterPhase::Idle,
            swings_part_hands: !a.waits_for_full_hand,
            swing_ticks: a.swing_ticks as i64,
            notification_scheduling: true,
            items: a.items.iter().map(|i| item(i)).collect(),
            hand_size_of: items.iter().map(|i| hand_of(i)).collect(),
            pickup_ticks: 0,
            window_opened: false,
            ticks_in_pickup: 0,
            drop_ticks: 0,
            saw_sink_blocked: false,
            window_opens: false,
            swing_entered_tick: None,
            swing_from: None,
            belt_grab_decided: true,
            after_swap: false,
            from_belt: a.source.0 == "belt",
            arm,
            turning,
            pickup,
            drop,
            control: match (controlled, planner.iter().find(|(id, _)| *id == a.id)) {
                (false, _) => always(),
                (true, Some((_, c))) if a.control.as_ref().is_none_or(|c| c.mode == "AUTO") => c.clone(),
                (true, _) => control_of(&a.id, &a.control, exact, window_cycle)?,
            },
        });
    }
    // MiningDrillArchetype.create (placeDrillInto): WORKING, holding its item at 0, both bars at 0, on always (fromConfig)
    // or its override (the cold controlled build); into a machine through its port: the item's input and stop
    // (the larger of its stack and the input's limit, plus the drill's margin), none where the machine takes no such item
    let mut drill_states = Vec::new();
    for d in &build.drills {
        let target = if let Some((_, spot, _)) = d.belt_drop {
            let belt = belt_index(d.target.1);
            let (_, _, lane) = producer_lanes[belt].unwrap();
            let stack = if d.drops_full_belt_stacks { shared_lanes[lane].stack_size } else { 1.0 };
            Target::Belt { belt, lane, spot: spot * 256.0, stack }
        } else if d.target.0 == "chest" {
            // a car's fuel slot first; what a drill does at a tank is not recorded
            Target::Container { container: chest_index(d.target.1), trunk_only: !chests[chest_index(d.target.1)].1.slots.as_ref().is_some_and(|s| s.drills_fill_own) }
        } else {
            let mi = machine_index(d.target.1);
            let tm = &machines[mi].1;
            let input = match tm.recipe.ingredients.iter().position(|(n, _)| *n == d.item) {
                Some(k) => Some((InvKind::Inventory, data.stack_size(&d.item)?.max(tm.limits[k]) + d.stop_margin)),
                None => None,
            };
            Target::Machine { machine: mi, inputs: vec![input] }
        };
        drill_states.push(crate::world::Drill {
            item: item(&d.item),
            status: crate::world::DRILL_WORKING,
            held: Inventory { records: vec![(item(&d.item), 0.0)], constant: false, writes: 0 },
            progress: 0.0,
            bonus: 0.0,
            mining_time: d.mining_time,
            step: d.step,
            bonus_step: d.bonus_step,
            results_placed: 0.0,
            target,
            control: if controlled { control_of(&d.id, &d.control, exact, window_cycle)? } else { always() },
            // SuppliedBurnerEnergy: a drill that has not worked yet holds no energy
            energy: d.burner_per_tick.map(|per_tick| crate::world::SuppliedBurner { per_tick, buffer: 0.0 }),
            attempted_drop: false,
            last_update_blocked: false,
            reports_chest_refusal: d.reports_chest_refusal,
        });
    }
    let n = inserters.len();
    let mut sched = Scheduling::new(members, channels.len(), n, &(0..n).collect::<Vec<_>>(), 0, false, false);
    let list = |name: String| channels.iter().position(|c| *c == name);
    sched.sleepers = chests.iter().map(|(_, c)| if keeps_sleepers(c) {
        Sleepers { for_items: list(c.items_channel()), for_room: list(c.room_channel()) }
    } else { Sleepers::default() }).collect();
    let rooms = drill_states.iter().map(|d| if let Target::Container { container, .. } = d.target { sched.sleepers[container].for_room } else { None }).collect();
    sched.set_drills(rooms);
    let world = World {
        casting: None,
        tick: 0,
        items: items.iter().map(|item| (*item).clone()).collect(),
        containers,
        machines: machine_states,
        inserters: inserter_states,
        world_inserter_order,
        drills: drill_states,
        sched,
        belts: Belts {
            belts: belt_states,
            lanes,
            traffics,
            stocks,
            shared_caps: shared_lanes.iter().map(|lane| crate::belts::SharedCaps {
                stacks: lane.most_stacks(), ..Default::default()
            }).collect(),
            shared_lanes,
            traffic_cap,
            stock_caps,
            output_belt: None,
            arm_waits: None, drop_log: None,
        },
        disturb: vec![],
        leads: None,
        transfers: None,
        states: None,
        copies_record: None,
        drops_record: None,
        timetable: None,
        wakes: Default::default(),
    };
    let labels = Labels {
        containers: chests.iter().map(|(_, c)| (c.id.clone(), c.gives().iter().map(|i| item(i)).collect())).collect(),
        machines: machines.iter().map(|(_, m)| m.id.clone()).collect(),
        recipes: machines.iter().map(|(_, m)| m.recipe_ref.name.clone()).collect(),
        belts: belts.iter().map(|(_, b)| b.id.clone()).collect(),
        inserters: inserters.iter().map(|a| (a.id.clone(), a.number)).collect(),
        channels,
        drills: build.drills.iter().map(|d| d.id.clone()).collect(),
        output_belt_lines: vec![],
    };
    Ok((world, labels))
}

#[cfg(test)]
mod tests {
    use super::world_of;
    use crate::build::build_of;
    use crate::config::{config_of_value, FactorioGameData, RadiusTable};
    use serde_json::{json, Value};

    const DATA: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../clock-generator/resources/data-filtered.json");

    fn game_data() -> FactorioGameData {
        serde_json::from_str(&std::fs::read_to_string(DATA).expect("the game data")).expect("the game data's JSON")
    }

    /// One turbo belt with iron plates on lane 1 and nothing on lane 2, picked from into chest 3
    fn empty_lane_build(sink: Value, filters: &[&str]) -> Value {
        json!({
            "setpoint": {"item": {"name": "iron-plate", "quality": "normal"}, "items_per_second": 1, "copies": 1},
            "machines": [],
            "belts": [{"id": 1, "type": "turbo-transport-belt", "lanes": [
                {"ingredient": {"name": "iron-plate", "quality": "normal"}, "stack_size": 4, "lane_end": {"kind": "dead_end"}},
                {"ingredient": null, "stack_size": 4, "lane_end": {"kind": "dead_end"}}
            ]}],
            "chests": [sink],
            "inserters": [{"id": 7, "source": {"type": "belt", "id": 1, "near_lane": 1, "pickup_length": 1, "pickup_layout": "side-straight"},
                "sink": {"type": "chest", "id": 3}, "prototype": "stack-inserter", "quality": "legendary", "stack_size": 16, "filters": filters.iter().map(|item| crate::ItemRef::normal(*item)).collect::<Vec<_>>()}],
        })
    }

    fn world_error(value: Value) -> Option<String> {
        let data = game_data();
        let config = config_of_value(value).expect("the build parses");
        let build = build_of(&config, &data).expect("the build prepares");
        world_of(&build, &data, &RadiusTable::builtin(), false).err()
    }

    /// A path position on one lane alone: the other lane ends before the pickup, and brings it nothing in a run of one copy
    #[test]
    fn a_lane_that_ends_before_a_pickup_gives_it_an_empty_stock() {
        let chest = json!({"id": 3, "type": "buffer-chest", "storage_size": 48, "item_filter": {"name": "iron-plate", "quality": "normal"}});
        let mut value = empty_lane_build(chest, &[]);
        value["belts"][0]["lanes"][1] = value["belts"][0]["lanes"][0].clone();
        use crate::world::belts::Stock;
        let filled = |value: &Value| {
            let data = game_data();
            let build = build_of(&config_of_value(value.clone()).expect("the build parses"), &data).expect("the build prepares");
            let (world, _) = world_of(&build, &data, &RadiusTable::builtin(), false).expect("the world builds");
            world.belts.stocks.iter().map(|stock| match stock {
                Stock::Backpressure { stock, .. } => !stock.is_empty(),
                Stock::Fed { stacks, .. } => !stacks.is_empty(),
                _ => panic!("a dead end's stock"),
            }).collect::<Vec<_>>()
        };
        assert_eq!(filled(&value), [true, true]);
        value["inserters"][0]["source"]["path_position"] = json!({"1": 4.5, "2": 4.5});
        assert_eq!(filled(&value), [true, true]);
        value["inserters"][0]["source"]["path_position"] = json!({"1": 4.5});
        assert_eq!(filled(&value), [true, false]);
    }

    #[test]
    fn a_rocket_silo_beside_an_empty_lane_builds_its_world() {
        let silo = json!({"id": 3, "type": "rocket-silo", "recipe_quality": "normal"});
        assert_eq!(world_error(empty_lane_build(silo, &["iron-plate"])), None);
    }

    /// A lane that states no end is a dead end at a pickup into a rocket silo and at the front of a belt end; a front pickup
    /// needs one on the lane it does not take from too
    #[test]
    fn a_pickup_from_lanes_that_state_no_end_builds_the_world_of_stated_dead_ends() {
        let ended = |mut value: Value, ends: [Value; 2]| {
            for (lane, end) in value["belts"][0]["lanes"].as_array_mut().unwrap().iter_mut().zip(ends) {
                lane["lane_end"] = end;
            }
            value
        };
        let infinite = || json!({"kind": "infinite"});
        let silo = || empty_lane_build(json!({"id": 3, "type": "rocket-silo", "recipe_quality": "normal"}), &["iron-plate"]);
        assert_eq!(world_error(ended(silo(), [Value::Null, Value::Null])), None);
        assert_eq!(world_error(ended(silo(), [infinite(), Value::Null])).as_deref(), Some("inserter:7: This belt pickup into rocket cargo is not supported."));

        let mut front = empty_lane_build(json!({"id": 3, "type": "buffer-chest", "item_filter": {"name": "iron-plate", "quality": "normal"}, "storage_size": 48}), &["iron-plate"]);
        front["belts"][0]["lanes"][1]["ingredient"] = json!({"name": "copper-plate", "quality": "normal"});
        front["inserters"][0]["source"]["pickup_layout"] = json!("front-straight-end");
        front["inserters"][0]["source"]["front_end_supply"] = json!("kept_fed");
        assert_eq!(world_error(ended(front.clone(), [Value::Null, Value::Null])), None);
        let refused = config_of_value(ended(front, [Value::Null, infinite()])).expect("the build parses");
        assert_eq!(build_of(&refused, &game_data()).err().as_deref(), Some("Inserter 7, Belt 1. Both lanes must have a dead end."));
    }

    /// An inserter with no filters into a wagon whose slots refuse the belt's items puts in what its belt carries: the
    /// iron plates, never the empty lane
    #[test]
    fn an_unfiltered_pickup_into_a_wagon_that_refuses_the_belts_items_builds_its_world() {
        let slot_filters: Vec<Value> = (1..=40).map(|slot| json!({"slot": slot, "item": {"name": "copper-plate", "quality": "normal"}})).collect();
        let wagon = json!({"id": 3, "type": "cargo-wagon", "quality": "normal", "slot_filters": slot_filters});
        assert_eq!(world_error(empty_lane_build(wagon, &[])), None);
    }

    /// An inserter with no filters from a belt with two empty lanes carries nothing, so it is admitted into a wagon
    #[test]
    fn an_unfiltered_pickup_from_an_empty_belt_carries_nothing() {
        let mut value = empty_lane_build(json!({"id": 3, "type": "cargo-wagon", "quality": "normal"}), &[]);
        value["belts"][0]["lanes"][0]["ingredient"] = Value::Null;
        let data = game_data();
        let build = build_of(&config_of_value(value.clone()).expect("the build parses"), &data).expect("the build prepares");
        assert!(build.inserters[0].items.is_empty(), "{:?}", build.inserters[0].items);
        assert_eq!(world_error(value), None);
    }

    #[test]
    fn a_cargo_wagon_beside_an_empty_lane_builds_its_world() {
        let wagon = json!({"id": 3, "type": "cargo-wagon", "quality": "normal"});
        assert_eq!(world_error(empty_lane_build(wagon, &["copper-plate"])), None);
    }

    /// Four inserters drop at spots onto a turbo belt of iron plates: `lanes` its lanes, `lane` the lane each drop names
    fn four_spot_drops(lanes: Value, lane: Option<u8>) -> Value {
        json!({
            "setpoint": {"item": {"name": "iron-plate", "quality": "normal"}, "items_per_second": 1, "copies": 1},
            "machines": [],
            "belts": [{"id": 1, "type": "turbo-transport-belt", "lanes": lanes}],
            "chests": [{"id": 1, "type": "infinity-chest", "item_filter": [{"item_name": {"name": "iron-plate", "quality": "normal"}, "request_count": 100}]}],
            "inserters": (0..4).map(|k| {
                let mut drop = json!({"position": -94.0 + 6.0 * k as f64});
                if let Some(lane) = lane {
                    drop["lane"] = json!(lane);
                }
                json!({"id": k + 1, "source": {"type": "chest", "id": 1}, "sink": {"type": "belt", "id": 1, "drop": drop},
                    "prototype": "stack-inserter", "quality": "legendary", "stack_size": 16})
            }).collect::<Vec<_>>(),
        })
    }

    /// The lanes and traffics each inserter's drop lands on
    fn drop_lanes(value: Value) -> Vec<(Vec<usize>, Vec<usize>)> {
        let data = game_data();
        let config = config_of_value(value).expect("the build parses");
        let build = build_of(&config, &data).expect("the build prepares");
        let (world, _) = world_of(&build, &data, &RadiusTable::builtin(), false).expect("the world builds");
        world.inserters.iter().map(|inserter| match &inserter.drop {
            crate::world::inserter::Drop::Belt { lanes, traffics, at_spot: true, .. } => (lanes.clone(), traffics.clone()),
            _ => panic!("a drop at a spot on the belt"),
        }).collect()
    }

    /// An either-lane drop (a spot with no lane) on a belt that lists its item on lane 1 and leaves lane 2 empty lands on
    /// lane 1's shared traffic, as the same four drops on lane 1 do, and as they did on a belt that listed one lane
    #[test]
    fn drops_that_name_no_lane_share_lane_ones_traffic() {
        let lanes = json!([{"ingredient": {"name": "iron-plate", "quality": "normal"}, "stack_size": 4}, {"ingredient": null, "stack_size": 4}]);
        let either = drop_lanes(four_spot_drops(lanes.clone(), None));
        assert_eq!(either.len(), 4);
        assert!(either.iter().all(|drop| *drop == either[0] && drop.0.len() == 1 && drop.1.len() == 1));
        assert_eq!(either, drop_lanes(four_spot_drops(lanes, Some(1))));
    }
}
