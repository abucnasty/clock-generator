//! What the inserters and machines held when a trial did not recover.
//! A trial that fails is stepped once more from the tick its item went, so a trial that recovers costs one copy of its
//! World and no tick asks who moved last. The second pass ends in the state the trial ended in, and on the way it meets
//! the start of the first short bin, which the end of a copy that is short only now and then does not show.

use super::{CopyBins, Rate, Res};
use crate::config::Labels;
use crate::copies::COPY_NUMBER_STRIDE;
use crate::serialization::json_numbers::{Number, serialize_number, serialize_optional_number};
use crate::world::{ContainerKind, Drop, Inserter, InserterPhase, InvKind, Item, Machine, MachineStatus, Pickup, World};
use serde::{Serialize, Serializer};

/// Items by name (`name@quality` above normal quality)
type Items = Vec<(String, f64)>;

fn serialize_items<S: Serializer>(items: &Items, serializer: S) -> Result<S::Ok, S::Error> {
    serializer.collect_map(items.iter().map(|(name, count)| (name, Number::from(*count))))
}

/// A trial that did not recover (`RecoveryFailureState`); ticks are the World's
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Failure {
    /// The tick the loss ended
    #[serde(serialize_with = "serialize_number")]
    pub restored_tick: f64,
    /// The first copy that fell short, from 1; absent where every copy held its rate and the trial failed on another check
    #[serde(skip_serializing_if = "Option::is_none", serialize_with = "serialize_optional_number")]
    pub copy: Option<f64>,
    /// The last tick of the last bin with full output before `first_short`; null where no bin after the loss had it
    #[serde(serialize_with = "serialize_optional_number")]
    pub last_full_tick: Option<f64>,
    /// The entity of that copy that stopped for good first, during the loss or after it; null where the copy still puts out
    pub stopped_first: Option<String>,
    /// The entities of that copy that did nothing at all since the loss began: they stopped before it, so before `stopped_first`
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub idle_since_cut: Vec<String>,
    /// The start of the first short bin after the last with full output
    #[serde(skip_serializing_if = "Option::is_none")]
    pub first_short: Option<State>,
    /// What each hand of that copy did in the bin before `first_short`, where there is one, and in the bin that fell short:
    /// where a hand came late or left part-full is read by laying one bin over the other
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub hands: Vec<HandLog>,
    pub end: State,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct State {
    #[serde(serialize_with = "serialize_number")]
    pub tick: f64,
    pub inserters: Vec<InserterState>,
    pub machines: Vec<MachineState>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct HandLog {
    pub id: String,
    /// Each tick it picked up items (a count above 0) or dropped some (below 0), with the item
    pub moves: Vec<(i64, String, i64)>,
    /// Each tick its window closed, with the items in the hand
    pub window_closed: Vec<(i64, i64)>,
    /// The hand each time its window closed on it part-full: what it still waited for, and what its source and target held
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub closed_part_full: Vec<InserterState>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct InserterState {
    pub id: String,
    pub phase: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub swing: Option<Swing>,
    pub window_open: bool,
    #[serde(serialize_with = "serialize_items")]
    pub hand: Items,
    /// The items that fill the hand: of the item it holds, or the first it carries
    #[serde(serialize_with = "serialize_number")]
    pub hand_size: f64,
    pub source: End,
    pub target: End,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub waits_for: Option<InserterWait>,
    /// The last tick it picked up or dropped an item since the loss began
    #[serde(serialize_with = "serialize_optional_number")]
    pub last_moved_tick: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Swing {
    pub to: &'static str,
    #[serde(serialize_with = "serialize_number")]
    pub ticks: f64,
    #[serde(serialize_with = "serialize_number")]
    pub of_ticks: f64,
}

/// An end of an inserter, with what it holds of the items the inserter carries
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct End {
    pub id: String,
    /// On a belt, the items in reach of the pickup; in a machine it drops into, ingredients and fuel together; absent for a
    /// belt the inserter drops on
    #[serde(skip_serializing_if = "Option::is_none", serialize_with = "serialize_optional_items")]
    pub holds: Option<Items>,
}

fn serialize_optional_items<S: Serializer>(items: &Option<Items>, serializer: S) -> Result<S::Ok, S::Error> {
    serialize_items(items.as_ref().expect("skipped where absent"), serializer)
}

/// What keeps a hand from moving; a shut window only where nothing else does. `TargetOutput`: its machine takes no
/// ingredient until some of what it made is taken away.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum InserterWait { SourceItems, TargetRoom, TargetOutput, Window }

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct MachineState {
    pub id: String,
    pub status: &'static str,
    #[serde(serialize_with = "serialize_items")]
    pub inputs: Items,
    #[serde(serialize_with = "serialize_items")]
    pub outputs: Items,
    #[serde(skip_serializing_if = "Vec::is_empty", serialize_with = "serialize_items")]
    pub fuel: Items,
    /// Shares of a craft and of a productivity bonus done
    #[serde(serialize_with = "serialize_number")]
    pub progress: f64,
    #[serde(serialize_with = "serialize_number")]
    pub productivity_progress: f64,
    /// The ingredients the next craft lacks
    #[serde(skip_serializing_if = "Vec::is_empty", serialize_with = "serialize_items")]
    pub lacks: Items,
    /// The last tick it finished a craft since the loss began
    #[serde(serialize_with = "serialize_optional_number")]
    pub last_finished_tick: Option<f64>,
}

/// How a copy fell short: its number from 0, the bin it did so in, and whether a branch of it put out nothing at the end
#[derive(Clone, Copy)]
pub(super) struct Short {
    copy: u64,
    pub(super) bin: usize,
    stopped: bool,
}

impl Short {
    pub(super) fn of(copy: u64, bins: &CopyBins, rates: &[Rate]) -> Option<Short> {
        let stopped = bins.branches.iter().any(|branch| branch.last() == Some(&0.0));
        first_short_bin(bins, rates).map(|bin| Short { copy, bin, stopped })
    }
}

/// The start of the copy's last run of short bins: a bin it is off its rate in right after one it is at it, or the first
/// bin of the trial. The bins are read from the first on, and again from the bin after each short one: a bin is short where,
/// with it, the bins read since then leave a branch off its rate (`Rate::holds`: behind by more than its hand, or ahead by
/// more than it may be).
fn first_short_bin(copy: &CopyBins, rates: &[Rate]) -> Option<usize> {
    let (mut from, mut short) = (0, None);
    for bin in 0..copy.bins.len() {
        if rates.iter().zip(&copy.branches).any(|(rate, bins)| !rate.holds(bins[from..=bin].iter())) {
            if bin == 0 || from < bin {
                short = Some(bin);
            }
            from = bin + 1;
        }
    }
    short
}

/// The last tick an entity did something, and the longest it had waited before that since the item was back
#[derive(Clone, Copy)]
struct Activity {
    done: f64,
    last: Option<i64>,
    longest_wait: i64,
}

impl Activity {
    fn note(&mut self, done: f64, tick: i64, restored_tick: i64) {
        if done != self.done {
            self.done = done;
            if let Some(last) = self.last.filter(|&last| last > restored_tick) {
                self.longest_wait = self.longest_wait.max(tick - last);
            }
            self.last = Some(tick);
        }
    }
}

fn named(world_items: &[crate::ItemRef], items: impl IntoIterator<Item = (Item, f64)>) -> Items {
    items.into_iter().map(|(item, count)| {
        let item = &world_items[item];
        (if item.quality == crate::Quality::Normal { item.name.clone() } else { format!("{}@{}", item.name, item.quality.as_str()) }, count)
    }).collect()
}

fn moved(inserter: &Inserter) -> f64 { inserter.items_picked_up + inserter.items_dropped }

struct Replay<'a> {
    world: World,
    labels: &'a Labels,
    restored_tick: i64,
    inserters: Vec<Activity>,
    machines: Vec<Activity>,
}

/// Steps a failed trial again from `world`, its state as the item went, to `restored_tick`, where `restore` brings the item
/// back, and through its bins (the ticks of one, and how many)
pub(super) fn failure_of(world: World, labels: &Labels, restored_tick: i64, restore: impl FnOnce(&mut World), (bin_ticks, bins): (i64, usize), short: Option<Short>) -> Res<Failure> {
    let idle = |done| Activity { done, last: None, longest_wait: 0 };
    let mut replay = Replay {
        inserters: world.inserters.iter().map(|a| idle(moved(a))).collect(),
        machines: world.machines.iter().map(|m| idle(m.craft_count as f64)).collect(),
        world, labels, restored_tick,
    };
    while replay.world.tick < restored_tick {
        replay.step()?;
    }
    restore(&mut replay.world);
    let of_copy: Vec<usize> = short.map_or(vec![], |Short { copy, .. }| (0..labels.inserters.len()).filter(|&k| copy_of(&labels.inserters[k].0) == Some(copy)).collect());
    let mut hands: Vec<HandLog> = of_copy.iter().map(|&k| HandLog { id: labels.inserters[k].0.clone(), moves: vec![], window_closed: vec![], closed_part_full: vec![] }).collect();
    let mut first_short = None;
    for bin in 0..bins {
        if short.is_some_and(|short| short.bin == bin) {
            first_short = Some(replay.state());
        }
        let logged = short.is_some_and(|short| bin == short.bin || bin + 1 == short.bin);
        for _ in 0..bin_ticks {
            let before: Vec<Inserter> = if logged { of_copy.iter().map(|&k| replay.world.inserters[k].clone()).collect() } else { vec![] };
            replay.step()?;
            for ((before, &k), log) in before.iter().zip(&of_copy).zip(&mut hands) {
                replay.log(before, k, log);
            }
        }
    }
    Ok(Failure {
        restored_tick: restored_tick as f64,
        copy: short.map(|short| short.copy as f64 + 1.0),
        last_full_tick: short.filter(|short| short.bin > 0).map(|short| (restored_tick + short.bin as i64 * bin_ticks) as f64),
        idle_since_cut: short.map_or(vec![], |short| replay.idle_since_cut(short.copy)),
        stopped_first: short.filter(|short| short.stopped).and_then(|short| replay.stopped_first(short.copy, bin_ticks)),
        first_short,
        hands,
        end: replay.state(),
    })
}

fn copy_of(id: &str) -> Option<u64> {
    id.rsplit(':').next().and_then(|n| n.parse::<u64>().ok()).map(|n| n / COPY_NUMBER_STRIDE)
}

impl Replay<'_> {
    fn log(&mut self, before: &Inserter, k: usize, log: &mut HandLog) {
        let now = &self.world.inserters[k];
        let tick = self.world.tick;
        let (took, put) = (now.items_picked_up - before.items_picked_up, now.items_dropped - before.items_dropped);
        for (count, held) in [(-put, before.held), (took, now.held)] {
            if let (true, Some((item, _))) = (count != 0.0, held) {
                log.moves.extend(named(&self.world.items, [(item, count)]).into_iter().map(|(item, count)| (tick, item, count as i64)));
            }
        }
        if before.enabled && !now.enabled {
            let count = now.held.map_or(0.0, |(_, count)| count);
            log.window_closed.push((tick, count as i64));
            if now.held.is_some_and(|(item, count)| count > 0.0 && count < now.hand_size_of[item]) {
                log.closed_part_full.push(self.inserter(k));
            }
        }
    }

    fn step(&mut self) -> Res<()> {
        crate::step(&mut self.world)?;
        let tick = self.world.tick;
        for (activity, inserter) in self.inserters.iter_mut().zip(&self.world.inserters) {
            activity.note(moved(inserter), tick, self.restored_tick);
        }
        for (activity, machine) in self.machines.iter_mut().zip(&self.world.machines) {
            activity.note(machine.craft_count as f64, tick, self.restored_tick);
        }
        Ok(())
    }

    fn activities(&self, copy: u64) -> impl Iterator<Item = (&String, &Activity)> {
        let ids = self.labels.inserters.iter().map(|(id, _)| id).chain(&self.labels.machines);
        ids.zip(self.inserters.iter().chain(&self.machines)).filter(move |(id, _)| copy_of(id) == Some(copy))
    }

    fn idle_since_cut(&self, copy: u64) -> Vec<String> {
        self.activities(copy).filter(|(_, activity)| activity.last.is_none()).map(|(id, _)| id.clone()).collect()
    }

    /// Of the copy's entities that have waited longer than ever before since the item was back, and for a whole bin, the one that
    /// moved last the longest ago
    fn stopped_first(&self, copy: u64, bin_ticks: i64) -> Option<String> {
        self.activities(copy)
            .filter_map(|(id, activity)| activity.last.map(|last| (last, activity.longest_wait, id)))
            .filter(|&(last, longest_wait, _)| self.world.tick - last > longest_wait.max(bin_ticks))
            .min_by_key(|&(last, ..)| last)
            .map(|(.., id)| id.clone())
    }

    fn state(&mut self) -> State {
        State {
            tick: self.world.tick as f64,
            inserters: (0..self.world.inserters.len()).map(|k| self.inserter(k)).collect(),
            machines: (0..self.world.machines.len()).map(|k| self.machine(k)).collect(),
        }
    }

    fn inserter(&mut self, k: usize) -> InserterState {
        let world = &mut self.world;
        let inserter = &world.inserters[k];
        let wanted = inserter.held.map_or_else(|| inserter.items.clone(), |(item, _)| vec![item]);
        let (source, offered): (&str, Vec<(Item, f64)>) = match &inserter.pickup {
            &Pickup::Container { container, .. } => (&self.labels.containers[container].0,
                inserter.items.iter().map(|&item| (item, world.containers[container].current_quantity(item))).collect()),
            &Pickup::Machine { machine, .. } => (&self.labels.machines[machine],
                inserter.items.iter().map(|&item| (item, world.machines[machine].inventory.get(item))).collect()),
            Pickup::Belt { belt, stocks, .. } => {
                let belts = &mut world.belts;
                let mut offered: Vec<(Item, f64)> = inserter.items.iter().map(|&item| (item, 0.0)).collect();
                let mut stacks = Vec::new();
                for (&lane, &stock) in belts.belts[*belt].lanes.iter().zip(stocks) {
                    belts.stocks[stock].stacks_with(world.tick, &mut belts.shared_lanes, &mut stacks);
                    if let Some(entry) = offered.iter_mut().find(|entry| belts.lanes[lane].item == Some(entry.0)) {
                        entry.1 += stacks.iter().map(|stack| stack.1).sum::<f64>();
                    }
                }
                (&self.labels.belts[*belt], offered)
            }
        };
        let (target, held_there, takes): (&str, Option<Vec<(Item, f64)>>, Vec<bool>) = match &inserter.drop {
            &Drop::Container { container } => {
                let container_state = &world.containers[container];
                (&self.labels.containers[container].0,
                    Some(inserter.items.iter().map(|&item| (item, match container_state.kind {
                        ContainerKind::Constant => 0.0,
                        _ => container_state.current_quantity(item),
                    })).collect()),
                    wanted.iter().map(|&item| !container_state.is_full_for(item)).collect())
            }
            &Drop::Machine { machine, .. } => {
                let state = &world.machines[machine];
                (&self.labels.machines[machine],
                    Some(inserter.items.iter().map(|&item| (item, input_held(state, item) + state.fuel_inventory.get(item))).collect()),
                    wanted.iter().map(|&item| !state.blocked_at(state.slot_of(item))).collect())
            }
            Drop::Belt { belt, .. } => (&self.labels.belts[*belt], None, vec![true; wanted.len()]),
        };
        let full = match &inserter.drop {
            &Drop::Machine { machine, .. } if world.machines[machine].output_blocked() => InserterWait::TargetOutput,
            _ => InserterWait::TargetRoom,
        };
        let hand_size = inserter.held.map(|h| h.0).or_else(|| inserter.items.first().copied()).map_or(0.0, |item| inserter.hand_size_of[item]);
        let has = |item: Item| offered.iter().any(|&(it, count)| it == item && count >= 1.0);
        let waits_for = match inserter.phase {
            InserterPhase::Swing => None,
            InserterPhase::Drop | InserterPhase::TargetFull => inserter.held.map(|_| full),
            _ if inserter.held.is_some_and(|(_, count)| count >= hand_size) => None,
            _ if !takes.contains(&true) => Some(full),
            _ if !wanted.iter().zip(&takes).any(|(&item, &takes)| takes && has(item)) => Some(InserterWait::SourceItems),
            _ => (!inserter.enabled).then_some(InserterWait::Window),
        };
        InserterState {
            id: self.labels.inserters[k].0.clone(),
            phase: match inserter.phase {
                InserterPhase::Idle => "idle",
                InserterPhase::Pickup => "pickup",
                InserterPhase::Swing => "swing",
                InserterPhase::Drop => "drop",
                InserterPhase::TargetFull => "target_full",
                InserterPhase::WaitingForSink => "waiting_for_target",
                InserterPhase::Disabled => "disabled",
            },
            swing: inserter.swing_entered_tick.map(|entered| Swing {
                to: if inserter.swing_from == Some(InserterPhase::Pickup) { "target" } else { "source" },
                ticks: (world.tick - entered) as f64,
                of_ticks: inserter.swing_ticks as f64,
            }),
            window_open: inserter.enabled,
            hand: named(&world.items, inserter.held),
            hand_size,
            source: End { id: source.into(), holds: Some(named(&world.items, offered)) },
            target: End { id: target.into(), holds: held_there.map(|items| named(&world.items, items)) },
            waits_for,
            last_moved_tick: self.inserters[k].last.map(|tick| tick as f64),
        }
    }

    fn machine(&self, k: usize) -> MachineState {
        let machine = &self.world.machines[k];
        let have = |kind, item| match kind {
            InvKind::Inventory => machine.inventory.get(item),
            InvKind::SelfIngredients => machine.self_inventory.get(item),
        };
        MachineState {
            id: self.labels.machines[k].clone(),
            status: match machine.status {
                MachineStatus::Working => "working",
                MachineStatus::ItemIngredientShortage => "ingredient_shortage",
                MachineStatus::FullOutput => "full_output",
                MachineStatus::NoFuel => "no_fuel",
            },
            inputs: named(&self.world.items, machine.inputs.iter().map(|input| (input.item, input_held(machine, input.item)))),
            outputs: named(&self.world.items, machine.results.iter().map(|&(item, _)| (item, machine.inventory.get(item)))),
            fuel: named(&self.world.items, machine.fuel_inventory.records.iter().copied()),
            progress: machine.seconds / machine.recipe_seconds,
            productivity_progress: machine.bonus_progress,
            lacks: if machine.seconds > 0.0 { vec![] } else {
                named(&self.world.items, machine.craft_needs.iter().map(|need| (need.item, need.required - have(need.inventory, need.item))).filter(|&(_, lacks)| lacks > 0.0))
            },
            last_finished_tick: self.machines[k].last.map(|tick| tick as f64),
        }
    }
}

/// What a machine holds of an ingredient, apart from what it made of the same item
fn input_held(machine: &Machine, item: Item) -> f64 {
    match machine.ingredient_inventory(item) {
        InvKind::Inventory => machine.inventory.get(item),
        InvKind::SelfIngredients => machine.self_inventory.get(item),
    }
}

#[cfg(test)]
#[path = "loss_failure_tests.rs"]
mod tests;
